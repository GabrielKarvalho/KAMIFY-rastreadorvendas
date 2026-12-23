import { sql } from "@/lib/db";
import { diaSP } from "@/lib/filtros";
import { sincronizarMeta } from "@/lib/meta-ads";

/*
 * Vendas que continuam sem anúncio (ex.: link mandado no WhatsApp, sem dados preenchidos antes)
 * são cruzadas com as compras que a própria Meta atribuiu a cada anúncio no mesmo dia.
 *
 * Para cada dia: sobra do anúncio = compras da Meta − vendas que o painel já liga a ele.
 * - Só um anúncio com sobra → a venda vai para ele.
 * - Vários: escolhe o único cuja sobra tem o valor da venda (até R$ 1 de diferença); se não der para saber, espera.
 * Só olha vendas pagas há mais de 20 min (a Meta demora para contar). Não reenvia nada para a Meta.
 */

const ESPERA_MIN = 20;
const DIAS = 7;

type Sobra = { ad: string; n: number; valor: number; campanha: string; cid: string; conjunto: string; sid: string; anuncio: string };

export async function reconciliarComMeta(): Promise<number> {
  const pendentes = (await sql`
    SELECT id, valor, to_char(pago_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS dia
    FROM vendas
    WHERE status = 'paid' AND pago_em IS NOT NULL AND utm_herdada_de IS NULL
      AND pago_em > now() - make_interval(days => ${DIAS}) AND pago_em < now() - make_interval(mins => ${ESPERA_MIN})
      AND NOT (coalesce(utm_content, '') ~ '\\|[0-9]+$' OR coalesce(utm_campaign, '') ~ '\\|[0-9]+$')
    ORDER BY pago_em`) as any[];
  if (!pendentes.length) return 0;

  let ligadas = 0;
  for (const dia of [...new Set(pendentes.map((p) => p.dia as string))]) {
    const [meta, painel] = await Promise.all([
      sql`SELECT ad_id, max(campaign_name) AS campanha, max(campaign_id) AS cid, max(adset_name) AS conjunto, max(adset_id) AS sid,
                 max(ad_name) AS anuncio, sum(compras_meta) AS n, sum(valor_meta) AS valor
          FROM ads_diario WHERE data = ${dia} AND compras_meta > 0 GROUP BY ad_id`,
      sql`SELECT substring(utm_content from '\\|([0-9]+)$') AS ad_id, count(*) AS n, sum(valor) AS valor
          FROM vendas
          WHERE status = 'paid' AND to_char(pago_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') = ${dia}
            AND utm_content ~ '\\|[0-9]+$'
          GROUP BY 1`,
    ]);
    const ja = new Map((painel as any[]).map((r) => [String(r.ad_id), { n: Number(r.n), valor: Number(r.valor) }]));
    const sobras: Sobra[] = (meta as any[])
      .map((m) => {
        const p = ja.get(String(m.ad_id)) || { n: 0, valor: 0 };
        return {
          ad: String(m.ad_id), n: Number(m.n) - p.n, valor: Number(m.valor) - p.valor,
          campanha: m.campanha || m.cid, cid: m.cid, conjunto: m.conjunto || m.sid, sid: m.sid, anuncio: m.anuncio || m.ad_id,
        };
      })
      .filter((s) => s.n > 0);

    for (const v of pendentes.filter((p) => p.dia === dia)) {
      const com = sobras.filter((s) => s.n > 0);
      if (!com.length) break;
      let alvo: Sobra | undefined;
      if (com.length === 1) alvo = com[0];
      else {
        const pelaSoma = com.filter((s) => Math.abs(s.valor / s.n - Number(v.valor)) <= 100);
        if (pelaSoma.length === 1) alvo = pelaSoma[0];
      }
      if (!alvo) continue; // ambíguo: deixa sem anúncio
      await sql`
        UPDATE vendas SET
          utm_source = coalesce(utm_source, 'facebook'),
          utm_campaign = ${`${alvo.campanha}|${alvo.cid}`}, utm_medium = ${`${alvo.conjunto}|${alvo.sid}`},
          utm_content = ${`${alvo.anuncio}|${alvo.ad}`}, utm_herdada_de = ${`meta:${alvo.ad}`}
        WHERE id = ${v.id} AND utm_herdada_de IS NULL`;
      alvo.n -= 1;
      alvo.valor -= Number(v.valor);
      ligadas++;
    }
  }
  return ligadas;
}

/** Para o agendador: atualiza as compras da Meta dos últimos dias (só se houver venda sem anúncio) e cruza. */
export async function reconciliarAgendado() {
  const [{ n }] = (await sql`
    SELECT count(*) AS n FROM vendas
    WHERE status = 'paid' AND utm_herdada_de IS NULL AND pago_em > now() - make_interval(days => ${DIAS})
      AND pago_em < now() - make_interval(mins => ${ESPERA_MIN})
      AND NOT (coalesce(utm_content, '') ~ '\\|[0-9]+$' OR coalesce(utm_campaign, '') ~ '\\|[0-9]+$')`) as any[];
  if (!Number(n)) return { pendentes: 0, ligadas: 0 };
  const erro = await sincronizarMeta(diaSP(-(DIAS - 1)), diaSP());
  return { pendentes: Number(n), ligadas: await reconciliarComMeta(), erroMeta: erro };
}

import { sql, garantirSchema } from "@/lib/db";
import { graphGet, graphPost, sincronizarMeta, adsConfigurado } from "@/lib/meta-ads";
import { notificarTodos } from "@/lib/push";
import { diaSP, brl } from "@/lib/filtros";

/**
 * Regras de gasto ("stop loss"): se um anúncio / conjunto / campanha gastou pelo menos R$ X no período
 * e tem no máximo N vendas pagas, pausa (ou só avisa).
 *
 * Roda a cada 5 min junto com /api/regras/executar. Cada item dispara no máximo 1x por dia por regra,
 * então se você reativar na mão, a regra não pausa de novo no mesmo dia.
 */

export type RegraGasto = {
  id: number;
  nome: string | null;
  ativo: boolean;
  nivel: "anuncio" | "conjunto" | "campanha";
  campanha_id: string | null;
  nome_contem: string | null;
  gasto_min: number;
  vendas_max: number;
  periodo: "hoje" | "3d" | "7d";
  respeitar_pix: boolean;
  acao: "pausar" | "avisar";
};

export const NIVEIS = {
  anuncio: { id: "ad_id", nome: "ad_name", utm: "utm_content", rotulo: "anúncio", plural: "anúncios" },
  conjunto: { id: "adset_id", nome: "adset_name", utm: "utm_medium", rotulo: "conjunto", plural: "conjuntos" },
  campanha: { id: "campaign_id", nome: "campaign_name", utm: "utm_campaign", rotulo: "campanha", plural: "campanhas" },
} as const;

export const PERIODOS = { hoje: ["Hoje", 0], "3d": ["Últimos 3 dias", -2], "7d": ["Últimos 7 dias", -6] } as const;

export type Candidato = {
  id: string;
  nome: string;
  gasto: number;
  vendas: number;
  pix_pendentes: number;
  motivo_pular?: string;
};

/** Descreve a regra em uma frase. */
export function descrever(r: Pick<RegraGasto, "nivel" | "gasto_min" | "vendas_max" | "periodo" | "acao">) {
  const n = NIVEIS[r.nivel];
  const vendas = r.vendas_max === 0 ? "sem nenhuma venda" : `com até ${r.vendas_max} venda${r.vendas_max > 1 ? "s" : ""}`;
  const per = r.periodo === "hoje" ? "hoje" : `nos ${PERIODOS[r.periodo][0].toLowerCase()}`;
  return `Se um ${n.rotulo} gastar ${brl(r.gasto_min)} ${per} ${vendas} → ${r.acao === "pausar" ? "pausar" : "só avisar"}`;
}

/** Itens que batem na condição da regra agora (sem mexer em nada). */
export async function avaliar(r: RegraGasto): Promise<Candidato[]> {
  const n = NIVEIS[r.nivel];
  const hoje = diaSP();
  const de = diaSP(PERIODOS[r.periodo][1]);

  const p: unknown[] = [de, hoje, r.gasto_min, r.vendas_max];
  let filtro = "";
  if (r.campanha_id) { p.push(r.campanha_id); filtro += ` AND a.campaign_id = $${p.length}`; }
  if (r.nome_contem) { p.push(`%${r.nome_contem}%`); filtro += ` AND a.${n.nome} ILIKE $${p.length}`; }

  const linhas = (await sql.query(
    `WITH g AS (
       SELECT a.${n.id} AS id, max(a.${n.nome}) AS nome, sum(a.gasto) AS gasto
       FROM ads_diario a
       WHERE a.data BETWEEN $1 AND $2 AND a.${n.id} IS NOT NULL${filtro}
       GROUP BY 1 HAVING sum(a.gasto) >= $3
     ), v AS (
       SELECT substring(${n.utm} from '\\|([0-9]+)$') AS id,
              count(*) FILTER (WHERE status = 'paid') AS vendas,
              count(*) FILTER (WHERE status = 'unpaid' AND metodo = 'pix' AND criado_em > now() - interval '30 minutes') AS pix_pendentes
       FROM vendas
       WHERE criado_em >= ($1::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
         AND criado_em <  (($2::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
       GROUP BY 1
     )
     SELECT g.id, g.nome, g.gasto, coalesce(v.vendas, 0) AS vendas, coalesce(v.pix_pendentes, 0) AS pix_pendentes
     FROM g LEFT JOIN v ON v.id = g.id
     WHERE coalesce(v.vendas, 0) <= $4
     ORDER BY g.gasto DESC`,
    p,
  )) as any[];

  return linhas.map((l) => ({
    id: String(l.id),
    nome: l.nome || String(l.id),
    gasto: Number(l.gasto),
    vendas: Number(l.vendas),
    pix_pendentes: Number(l.pix_pendentes),
    motivo_pular: r.respeitar_pix && Number(l.pix_pendentes) > 0 ? "tem PIX gerado aguardando pagamento" : undefined,
  }));
}

/** Atualiza o gasto de hoje (e dos dias da regra mais longa) antes de avaliar. */
async function atualizarGasto(regras: RegraGasto[]) {
  if (!adsConfigurado()) return "Meta Ads não configurada (META_ADS_TOKEN / META_AD_ACCOUNT_IDS)";
  const maisLongo = Math.min(...regras.map((r) => PERIODOS[r.periodo][1]));
  return sincronizarMeta(diaSP(maisLongo), diaSP());
}

/** Roda todas as regras de gasto ligadas. Seguro chamar várias vezes. */
export async function executarRegrasGasto() {
  await garantirSchema();
  const regras = (await sql`SELECT * FROM regras_gasto WHERE ativo ORDER BY id`) as RegraGasto[];
  if (!regras.length) return [];

  const erroSync = await atualizarGasto(regras);
  if (erroSync) {
    // sem gasto atualizado não dá para decidir com segurança
    await sql`UPDATE regras_gasto SET ultimo_em = now(), ultimo_msg = ${"não rodou: " + erroSync.slice(0, 300)} WHERE ativo`;
    return [`erro ao ler a Meta: ${erroSync}`];
  }

  const hoje = diaSP();
  const feitas: string[] = [];

  for (const r of regras) {
    const n = NIVEIS[r.nivel];
    let disparos = 0;
    try {
      const candidatos = await avaliar(r);
      for (const c of candidatos) {
        if (c.motivo_pular) continue;

        // reserva o item para hoje (impede repetir e impede pausar de novo se você reativar)
        const [reservado] = (await sql`
          INSERT INTO regras_gasto_disparos (regra_id, objeto_id, dia, nivel, nome, gasto, vendas, acao)
          VALUES (${r.id}, ${c.id}, ${hoje}, ${r.nivel}, ${c.nome}, ${c.gasto}, ${c.vendas}, ${r.acao})
          ON CONFLICT DO NOTHING RETURNING objeto_id`) as any[];
        if (!reservado) continue;

        let ok = false;
        let msg = "";
        try {
          // confere o status AO VIVO na Meta (o que está no banco pode ter até 1h)
          const atual = await graphGet(c.id, { fields: "status,effective_status" });
          if (atual.effective_status !== "ACTIVE") {
            await sql`DELETE FROM regras_gasto_disparos WHERE regra_id = ${r.id} AND objeto_id = ${c.id} AND dia = ${hoje}`;
            continue; // já pausado / em análise / pai pausado: nada a fazer
          }
          if (r.acao === "pausar") {
            const resp = await graphPost(c.id, { status: "PAUSED" });
            await sql`UPDATE meta_objetos SET status = 'PAUSED', status_config = 'PAUSED', atualizado_em = now() WHERE id = ${c.id}`;
            await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                      VALUES (${c.id}, ${r.nivel}, ${c.nome}, 'regra-gasto', 'ACTIVE', 'PAUSED', true, ${JSON.stringify(resp).slice(0, 500)})`;
            msg = `pausado: gastou ${brl(c.gasto)} com ${c.vendas} venda(s)`;
          } else {
            msg = `aviso: gastou ${brl(c.gasto)} com ${c.vendas} venda(s)`;
          }
          ok = true;
        } catch (e: any) {
          msg = String(e?.message || e).slice(0, 400);
          if (/ads_management|permission|permiss/i.test(msg)) msg = "token da Meta sem permissão ads_management";
          await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                    VALUES (${c.id}, ${r.nivel}, ${c.nome}, 'regra-gasto', 'ACTIVE', 'PAUSED', false, ${msg})`.catch(() => {});
          if (!/ads_management/.test(msg)) {
            // falha passageira (rede, limite da Meta): solta a reserva e tenta de novo na próxima rodada, sem notificar
            await sql`DELETE FROM regras_gasto_disparos WHERE regra_id = ${r.id} AND objeto_id = ${c.id} AND dia = ${hoje}`;
            feitas.push(`${c.nome}: erro, tenta de novo em 5 min (${msg})`);
            continue;
          }
        }
        await sql`UPDATE regras_gasto_disparos SET ok = ${ok}, msg = ${msg}, em = now()
                  WHERE regra_id = ${r.id} AND objeto_id = ${c.id} AND dia = ${hoje}`;
        disparos++;
        feitas.push(`${c.nome}: ${msg}`);

        await notificarTodos({
          title: !ok ? "⚠️ Regra não conseguiu pausar" : r.acao === "pausar" ? "⛔ Anúncio pausado pela regra" : "👀 Regra de gasto",
          body: `${c.nome} — ${ok ? `${brl(c.gasto)} gastos, ${c.vendas} venda(s)` : msg}`,
          url: "/painel/regras",
          tag: `regra-gasto-${r.id}-${c.id}`,
        }).catch(() => {});
      }
      const resumo = disparos
        ? `${disparos} ${disparos > 1 ? n.plural : n.rotulo} ${r.acao === "pausar" ? "pausado(s)" : "avisado(s)"}`
        : candidatos.some((c) => c.motivo_pular)
          ? "nada pausado (há PIX aguardando pagamento)"
          : "nenhum item bateu na regra";
      await sql`UPDATE regras_gasto SET ultimo_em = now(), ultimo_msg = ${resumo} WHERE id = ${r.id}`;
    } catch (e: any) {
      const msg = String(e?.message || e).slice(0, 300);
      await sql`UPDATE regras_gasto SET ultimo_em = now(), ultimo_msg = ${"erro: " + msg} WHERE id = ${r.id}`;
      feitas.push(`regra ${r.id}: erro ${msg}`);
    }
  }
  if (feitas.length) await sql`DELETE FROM meta_sync WHERE chave LIKE '%:objetos'`;
  return feitas;
}

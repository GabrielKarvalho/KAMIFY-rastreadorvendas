import { send } from "@vercel/queue";
import { sql, garantirSchema } from "@/lib/db";
import { graphPost } from "@/lib/meta-ads";
import { notificarTodos } from "@/lib/push";

export const TOPICO_REGRAS = "regras-orcamento";
/** Padrão da regra: volta para R$ 45,00 às 23:50 (horário de Brasília). */
export const REGRA_VALOR_PADRAO = 4500;
export const REGRA_HORA_PADRAO = "23:50";
/** Se o agendador atrasar, a regra ainda roda até 2h depois do horário; depois disso, só no dia seguinte. */
const JANELA_MIN = 120;

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Ocorrência mais recente de `hora` (horário de Brasília, UTC−3): o dia dela e quantos minutos já se passaram.
 * Ex.: regra 23:50, agora 00:10 → a ocorrência é a de ontem, 20 min atrás (atravessa a meia-noite certinho).
 */
export function ocorrenciaAtual(hora: string) {
  const d = new Date(Date.now() - 3 * 3600_000);
  const agora = d.getUTCHours() * 60 + d.getUTCMinutes();
  const alvo = paraMinutos(hora);
  const ontem = agora < alvo;
  const dia = new Date(d.getTime() - (ontem ? 86400_000 : 0)).toISOString().slice(0, 10);
  return { dia, passados: ontem ? agora + 1440 - alvo : agora - alvo };
}
const paraMinutos = (hora: string) => {
  const [h, m] = hora.split(":").map(Number);
  return h * 60 + m;
};

/** Segundos até a próxima ocorrência de `hora` (hoje, se ainda não passou; senão amanhã). */
function segundosAte(hora: string) {
  const d = new Date(Date.now() - 3 * 3600_000);
  const agoraSeg = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  let delta = paraMinutos(hora) * 60 - agoraSeg;
  if (delta < 0) delta += 86400;
  return { delta, dia: new Date(Date.now() - 3 * 3600_000 + delta * 1000).toISOString().slice(0, 10) };
}

/** Agenda na fila da Vercel a execução exata da próxima ocorrência (o agendador do GitHub fica de reserva). */
export async function agendarProxima(hora: string) {
  const { delta, dia } = segundosAte(hora);
  await send(TOPICO_REGRAS, { hora, dia }, {
    delaySeconds: delta + 5,
    retentionSeconds: Math.min(604800, delta + 6 * 3600),
    idempotencyKey: `regra-${hora}-${dia}`,
  });
  return delta;
}

/**
 * Roda as regras que já chegaram no horário hoje e ainda não rodaram.
 * Seguro chamar várias vezes: cada regra é "reservada" para o dia antes de mexer na Meta, então roda no máximo 1x por dia.
 */
export async function executarRegrasDevidas() {
  await garantirSchema();
  const regras = (await sql`SELECT * FROM regras_orcamento WHERE ativo`) as any[];
  const feitas: string[] = [];

  for (const r of regras) {
    const { dia, passados } = ocorrenciaAtual(r.hora);
    if (passados >= JANELA_MIN) continue;
    const [reservada] = (await sql`
      UPDATE regras_orcamento SET ultimo_dia = ${dia}, ultimo_em = now()
      WHERE objeto_id = ${r.objeto_id} AND ativo AND ultimo_dia IS DISTINCT FROM ${dia}
      RETURNING objeto_id`) as any[];
    if (!reservada) continue;

    const [obj] = (await sql`SELECT nome, nivel, orcamento, tipo_orcamento FROM meta_objetos WHERE id = ${r.objeto_id}`) as any[];
    const nome = obj?.nome || r.nome || r.objeto_id;
    const de = obj?.orcamento != null ? String(obj.orcamento) : null;
    let ok = true;
    let msg: string;
    try {
      if (obj && obj.tipo_orcamento === "total") throw new Error("este item usa orçamento total, não diário");
      const resp = await graphPost(r.objeto_id, { daily_budget: String(r.valor) });
      await sql`UPDATE meta_objetos SET orcamento = ${r.valor}, atualizado_em = now() WHERE id = ${r.objeto_id}`;
      msg = `orçamento → ${brl(r.valor)}`;
      await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                VALUES (${r.objeto_id}, ${obj?.nivel ?? r.nivel}, ${nome}, 'regra-orcamento', ${de}, ${String(r.valor)}, true,
                        ${JSON.stringify(resp).slice(0, 500)})`;
    } catch (e: any) {
      ok = false;
      msg = String(e?.message || e).slice(0, 500);
      await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                VALUES (${r.objeto_id}, ${obj?.nivel ?? r.nivel}, ${nome}, 'regra-orcamento', ${de}, ${String(r.valor)}, false, ${msg})`;
    }
    await sql`UPDATE regras_orcamento SET ultimo_ok = ${ok}, ultimo_msg = ${msg} WHERE objeto_id = ${r.objeto_id}`;
    feitas.push(`${nome}: ${ok ? "ok" : "erro"} (${msg})`);

    await notificarTodos({
      title: ok ? "⏰ Orçamento ajustado" : "⚠️ Regra de orçamento falhou",
      body: ok ? `${nome} voltou para ${brl(r.valor)}/dia.` : `${nome}: ${msg}`,
      url: "/painel/campanhas",
      tag: `regra-${r.objeto_id}`,
    }).catch(() => {});
  }
  if (feitas.length) await sql`DELETE FROM meta_sync WHERE chave LIKE '%:objetos'`;

  // garante o agendamento exato de amanhã (e de hoje, se ainda não passou)
  for (const hora of new Set(regras.map((r) => r.hora as string))) {
    await agendarProxima(hora).catch((e) => console.error("agendar regra", hora, e?.message));
  }
  return feitas;
}

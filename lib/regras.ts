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
    // reserva a regra para o dia. Também retoma uma execução que falhou ou foi interrompida
    // (mais de 3 min sem resultado), até 3 tentativas por dia.
    const [reservada] = (await sql`
      UPDATE regras_orcamento SET
        tentativas = CASE WHEN ultimo_dia = ${dia} THEN tentativas + 1 ELSE 1 END,
        ultimo_dia = ${dia}, ultimo_em = now(), ultimo_ok = NULL, ultimo_msg = NULL
      WHERE objeto_id = ${r.objeto_id} AND ativo AND (
        ultimo_dia IS DISTINCT FROM ${dia}
        OR (ultimo_ok IS DISTINCT FROM true AND ultimo_em < now() - interval '3 minutes' AND tentativas < 3)
      )
      RETURNING objeto_id, tentativas`) as any[];
    if (!reservada) continue;

    let ok = false;
    let msg = "";
    let nome = r.nome || r.objeto_id;
    try {
      const [obj] = (await sql`SELECT nome, nivel, orcamento, tipo_orcamento FROM meta_objetos WHERE id = ${r.objeto_id}`) as any[];
      nome = obj?.nome || nome;
      const de = obj?.orcamento != null ? String(obj.orcamento) : null;
      try {
        if (obj && obj.tipo_orcamento === "total") throw new Error("este item usa orçamento total, não diário");
        const resp = await graphPost(r.objeto_id, { daily_budget: String(r.valor) });
        ok = true;
        msg = `orçamento → ${brl(r.valor)}`;
        await sql`UPDATE meta_objetos SET orcamento = ${r.valor}, atualizado_em = now() WHERE id = ${r.objeto_id}`;
        await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                  VALUES (${r.objeto_id}, ${obj?.nivel ?? r.nivel}, ${nome}, 'regra-orcamento', ${de}, ${String(r.valor)}, true,
                          ${JSON.stringify(resp).slice(0, 500)})`.catch(() => {});
      } catch (e: any) {
        if (ok) throw e;
        msg = (String(e?.message || e) || "erro desconhecido").slice(0, 500);
        await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                  VALUES (${r.objeto_id}, ${obj?.nivel ?? r.nivel}, ${nome}, 'regra-orcamento', ${de}, ${String(r.valor)}, false, ${msg})`.catch(() => {});
      }
    } catch (e: any) {
      if (!ok) msg = (String(e?.message || e) || "erro desconhecido").slice(0, 500);
    }
    if (!ok && reservada.tentativas < 3) msg += ` (tentativa ${reservada.tentativas} de 3; tenta de novo em alguns minutos)`;
    await sql`UPDATE regras_orcamento SET ultimo_ok = ${ok}, ultimo_msg = ${msg} WHERE objeto_id = ${r.objeto_id}`;
    console.log("regra", r.objeto_id, ok ? "ok" : "erro", msg);
    feitas.push(`${nome}: ${ok ? "ok" : "erro"} (${msg})`);

    // avisa no sucesso e só na última falha (não toca o celular a cada nova tentativa)
    if (ok || reservada.tentativas >= 3) {
      await notificarTodos({
        title: ok ? "⏰ Orçamento ajustado" : "⚠️ Regra de orçamento falhou",
        body: ok ? `${nome} foi para ${brl(r.valor)}/dia.` : `${nome}: ${msg}`,
        url: "/painel/campanhas",
        tag: `regra-${r.objeto_id}`,
      }).catch(() => {});
    }
  }
  if (feitas.length) await sql`DELETE FROM meta_sync WHERE chave LIKE '%:objetos'`;

  // garante o agendamento exato de amanhã (e de hoje, se ainda não passou)
  for (const hora of new Set(regras.map((r) => r.hora as string))) {
    await agendarProxima(hora).catch((e) => console.error("agendar regra", hora, e?.message));
  }
  return feitas;
}

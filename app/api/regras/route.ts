import { NextRequest, NextResponse } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { estaLogado } from "@/lib/auth";
import { REGRA_HORA_PADRAO, REGRA_VALOR_PADRAO, agendarProxima, ocorrenciaAtual } from "@/lib/regras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liga/desliga a regra "voltar orçamento diário para R$ X às HH:MM" de uma campanha/conjunto.
 * body: { id, ativo: boolean, valor?: centavos, hora?: "HH:MM" }
 */
export async function POST(req: NextRequest) {
  if (!(await estaLogado())) return NextResponse.json({ ok: false, erro: "não autorizado" }, { status: 401 });
  await garantirSchema();

  const b = await req.json().catch(() => ({}));
  const id = String(b.id || "");
  if (!/^\d+$/.test(id)) return NextResponse.json({ ok: false, erro: "id inválido" }, { status: 400 });

  // apaga o aviso de erro da última execução (botão ✕)
  if (b.limparErro) {
    await sql`UPDATE regras_orcamento SET ultimo_em = NULL, ultimo_ok = NULL, ultimo_msg = NULL WHERE objeto_id = ${id}`;
    return NextResponse.json({ ok: true });
  }

  if (!b.ativo) {
    // desliga e guarda o valor escolhido (para a próxima vez que ligar)
    const v = b.valor != null ? Math.round(Number(b.valor)) : null;
    await sql`UPDATE regras_orcamento SET ativo = false,
                valor = CASE WHEN ${v}::int >= 100 THEN ${v}::int ELSE valor END
              WHERE objeto_id = ${id}`;
    return NextResponse.json({ ok: true });
  }

  const valor = b.valor != null ? Math.round(Number(b.valor)) : REGRA_VALOR_PADRAO;
  const hora = b.hora != null ? String(b.hora) : REGRA_HORA_PADRAO;
  if (!Number.isFinite(valor) || valor < 100) return NextResponse.json({ ok: false, erro: "valor mínimo R$ 1,00" }, { status: 400 });
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return NextResponse.json({ ok: false, erro: "horário inválido" }, { status: 400 });

  const [obj] = (await sql`SELECT nome, nivel, tipo_orcamento FROM meta_objetos WHERE id = ${id}`) as any[];
  if (!obj) return NextResponse.json({ ok: false, erro: "objeto não encontrado — clique em Atualizar" }, { status: 404 });
  if (obj.tipo_orcamento !== "diario") {
    return NextResponse.json({ ok: false, erro: "a regra só funciona em itens com orçamento diário próprio" }, { status: 400 });
  }

  // a primeira execução é sempre a PRÓXIMA ocorrência (ligar não mexe no orçamento na hora)
  const ultimoDia = ocorrenciaAtual(hora).dia;

  await sql`
    INSERT INTO regras_orcamento (objeto_id, nivel, nome, valor, hora, ativo, ultimo_dia)
    VALUES (${id}, ${obj.nivel}, ${obj.nome}, ${valor}, ${hora}, true, ${ultimoDia})
    ON CONFLICT (objeto_id) DO UPDATE SET valor = EXCLUDED.valor, hora = EXCLUDED.hora,
      nome = EXCLUDED.nome, nivel = EXCLUDED.nivel,
      ultimo_dia = CASE WHEN regras_orcamento.ativo THEN regras_orcamento.ultimo_dia ELSE EXCLUDED.ultimo_dia END,
      ultimo_em  = CASE WHEN regras_orcamento.ativo THEN regras_orcamento.ultimo_em  ELSE NULL END,
      ultimo_ok  = CASE WHEN regras_orcamento.ativo THEN regras_orcamento.ultimo_ok  ELSE NULL END,
      ultimo_msg = CASE WHEN regras_orcamento.ativo THEN regras_orcamento.ultimo_msg ELSE NULL END,
      ativo = true`;

  const agendado = await agendarProxima(hora).then(() => true, (e) => (console.error("agendar regra", e?.message), false));
  return NextResponse.json({ ok: true, agendado });
}

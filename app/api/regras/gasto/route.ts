import { NextRequest, NextResponse } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { estaLogado } from "@/lib/auth";
import { avaliar, NIVEIS, PERIODOS, type RegraGasto } from "@/lib/regras-gasto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const erro = (msg: string, status = 400) => NextResponse.json({ ok: false, erro: msg }, { status });

/**
 * Regras de gasto.
 * body: { op: "salvar", regra: {...} }   cria (sem id) ou edita (com id)
 *       { op: "ligar", id, ativo }
 *       { op: "excluir", id }
 *       { op: "simular", regra: {...} }  mostra o que seria pausado agora, sem mexer em nada
 */
export async function POST(req: NextRequest) {
  if (!(await estaLogado())) return erro("não autorizado", 401);
  await garantirSchema();
  const b = await req.json().catch(() => ({}));
  const op = String(b.op || "");

  if (op === "ligar" || op === "excluir") {
    const id = Number(b.id);
    if (!Number.isInteger(id)) return erro("id inválido");
    if (op === "excluir") await sql`DELETE FROM regras_gasto WHERE id = ${id}`;
    else await sql`UPDATE regras_gasto SET ativo = ${!!b.ativo} WHERE id = ${id}`;
    return NextResponse.json({ ok: true });
  }

  if (op !== "salvar" && op !== "simular") return erro("operação inválida");

  const x = b.regra || {};
  const regra: RegraGasto = {
    id: Number(x.id) || 0,
    nome: x.nome ? String(x.nome).slice(0, 80) : null,
    ativo: x.ativo !== false,
    nivel: x.nivel in NIVEIS ? x.nivel : "anuncio",
    campanha_id: /^\d+$/.test(String(x.campanha_id || "")) ? String(x.campanha_id) : null,
    nome_contem: x.nome_contem ? String(x.nome_contem).trim().slice(0, 80) || null : null,
    gasto_min: Math.round(Number(x.gasto_min)),
    vendas_max: Math.max(0, Math.round(Number(x.vendas_max) || 0)),
    periodo: x.periodo in PERIODOS ? x.periodo : "hoje",
    respeitar_pix: x.respeitar_pix !== false,
    acao: x.acao === "avisar" ? "avisar" : "pausar",
  };
  if (!Number.isFinite(regra.gasto_min) || regra.gasto_min < 100) return erro("o gasto mínimo precisa ser pelo menos R$ 1,00");
  if (regra.vendas_max > 50) return erro("máximo de vendas muito alto");

  if (op === "simular") {
    const itens = await avaliar(regra);
    return NextResponse.json({ ok: true, itens });
  }

  if (regra.id) {
    await sql`UPDATE regras_gasto SET nome = ${regra.nome}, nivel = ${regra.nivel}, campanha_id = ${regra.campanha_id},
                nome_contem = ${regra.nome_contem}, gasto_min = ${regra.gasto_min}, vendas_max = ${regra.vendas_max},
                periodo = ${regra.periodo}, respeitar_pix = ${regra.respeitar_pix}, acao = ${regra.acao}
              WHERE id = ${regra.id}`;
  } else {
    await sql`INSERT INTO regras_gasto (nome, ativo, nivel, campanha_id, nome_contem, gasto_min, vendas_max, periodo, respeitar_pix, acao)
              VALUES (${regra.nome}, true, ${regra.nivel}, ${regra.campanha_id}, ${regra.nome_contem}, ${regra.gasto_min},
                      ${regra.vendas_max}, ${regra.periodo}, ${regra.respeitar_pix}, ${regra.acao})`;
  }
  return NextResponse.json({ ok: true });
}

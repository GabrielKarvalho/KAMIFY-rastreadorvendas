import { NextRequest, NextResponse } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { estaLogado } from "@/lib/auth";
import { ehFixo, limparColunas } from "@/lib/colunas";
import { carregarConjuntos, CHAVE_ATIVO, PREFIXO } from "@/lib/colunas-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const erro = (msg: string, status = 400) => NextResponse.json({ ok: false, erro: msg }, { status });
const gravar = (chave: string, valor: string) =>
  sql`INSERT INTO config (chave, valor) VALUES (${chave}, ${valor})
      ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`;

/**
 * Conjuntos de colunas da tabela de Campanhas.
 * { acao: "usar", id } · { acao: "salvar", id?, nome, colunas } (sem id = cria novo; já passa a usar)
 * { acao: "excluir", id } (nos fixos, volta ao original)
 */
export async function POST(req: NextRequest) {
  if (!(await estaLogado())) return erro("não autorizado", 401);
  await garantirSchema();
  const b = (await req.json().catch(() => null)) || {};
  const { conjuntos } = await carregarConjuntos();
  const existe = (id: string) => conjuntos.some((c) => c.id === id);

  if (b.acao === "salvar") {
    const nome = String(b.nome || "").trim().slice(0, 40);
    const colunas = limparColunas(b.colunas);
    if (!nome) return erro("dê um nome para o conjunto");
    if (!colunas.length) return erro("escolha pelo menos uma coluna");
    const id = b.id ? String(b.id) : `c${Date.now().toString(36)}`;
    if (b.id && !existe(id)) return erro("conjunto não encontrado", 404);
    if (!b.id && conjuntos.length >= 20) return erro("limite de 20 conjuntos");
    if (conjuntos.some((c) => c.id !== id && c.nome.toLowerCase() === nome.toLowerCase())) return erro("já existe um conjunto com esse nome");
    await gravar(PREFIXO + id, JSON.stringify({ nome, colunas }));
    await gravar(CHAVE_ATIVO, id);
    return NextResponse.json({ ok: true, id });
  }

  const id = String(b.id || "");
  if (!existe(id)) return erro("conjunto não encontrado", 404);
  if (b.acao === "usar") {
    await gravar(CHAVE_ATIVO, id);
    return NextResponse.json({ ok: true, id });
  }
  if (b.acao === "excluir") {
    await sql`DELETE FROM config WHERE chave = ${PREFIXO + id}`;
    if (!ehFixo(id)) await sql`DELETE FROM config WHERE chave = ${CHAVE_ATIVO} AND valor = ${id}`;
    return NextResponse.json({ ok: true });
  }
  return erro("ação inválida");
}

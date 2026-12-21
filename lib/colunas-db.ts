import { sql } from "@/lib/db";
import { CONJUNTOS_FIXOS, limparColunas, type Conjunto } from "@/lib/colunas";

/** Cada conjunto salvo é uma linha em `config`; "colunas:ativo" guarda o que está em uso. */
export const PREFIXO = "colunas:conj:";
export const CHAVE_ATIVO = "colunas:ativo";

/** Conjuntos fixos (com as edições salvas por cima) + os criados no painel, e qual está em uso. */
export async function carregarConjuntos(): Promise<{ conjuntos: Conjunto[]; ativo: Conjunto; editados: string[] }> {
  const rows = (await sql`SELECT chave, valor FROM config
                          WHERE chave = ${CHAVE_ATIVO} OR starts_with(chave, ${PREFIXO}) ORDER BY chave`) as any[];
  const salvos = new Map<string, Conjunto>();
  let idAtivo = "";
  for (const r of rows) {
    if (r.chave === CHAVE_ATIVO) { idAtivo = r.valor || ""; continue; }
    const id = String(r.chave).slice(PREFIXO.length);
    try {
      const j = JSON.parse(r.valor);
      const colunas = limparColunas(j.colunas);
      if (colunas.length) salvos.set(id, { id, nome: String(j.nome || id), colunas });
    } catch { /* linha inválida: ignora e usa o original */ }
  }
  const editados = [...salvos.keys()];
  const conjuntos = CONJUNTOS_FIXOS.map((c) => {
    const s = salvos.get(c.id);
    salvos.delete(c.id);
    return s || c;
  }).concat([...salvos.values()]);
  return { conjuntos, ativo: conjuntos.find((c) => c.id === idAtivo) || conjuntos[0], editados };
}

/** Colunas da tabela de Campanhas. Sem banco aqui: este arquivo também roda no navegador (editor de colunas). */

export type DefColuna = { t: string; dica?: string; semOrdem?: boolean };

/** Tudo o que pode virar coluna: chave → título padrão. */
export const CATALOGO: Record<string, DefColuna> = {
  status: { t: "Status", dica: "Liga/desliga e situação na Meta", semOrdem: true },
  veiculacao: { t: "Veiculação", dica: "Liga/desliga e a situação da veiculação sempre por escrito", semOrdem: true },
  n_anuncios: { t: "Anúncios", dica: "Anúncios veiculando / total (sem excluídos e arquivados)" },
  orcamento: { t: "Orçamento" },
  vendas: { t: "Vendas", dica: "Vendas pagas registradas pela gateway" },
  cpa: { t: "CPA", dica: "Gasto ÷ vendas pagas" },
  gasto: { t: "Gastos" },
  fat: { t: "Faturamento", dica: "líquido de taxas" },
  bruto: { t: "Faturamento bruto", dica: "Valor total das vendas pagas, sem descontar taxas" },
  lucro: { t: "Lucro", dica: "Faturamento líquido − gasto − imposto da Meta − imposto sobre vendas" },
  grana: { t: "Grana no Bolso", dica: "Valor de conversão da compra − valor gasto (sem descontar taxas e impostos)" },
  roas: { t: "ROAS", dica: "Faturamento líquido ÷ gasto" },
  roas_compras: { t: "ROAS de compras", dica: "Valor de conversão da compra (bruto) ÷ valor gasto" },
  margem: { t: "Margem" },
  roi: { t: "ROI" },
  pix_gerados: { t: "PIX gerados" },
  conv_pix: { t: "Conv. PIX" },
  cliques_link: { t: "Cliques", dica: "Cliques no link (Meta)" },
  cliques: { t: "Cliques (todos)", dica: "Todos os cliques no anúncio (Meta)" },
  lp_views: { t: "Visitas", dica: "Visualizações da página de destino (Meta)" },
  conexao: { t: "Conexão", dica: "Visitas ÷ cliques: quantos dos que clicaram carregaram o site" },
  cpv: { t: "Custo/visita", dica: "Gasto ÷ visualizações da página de destino" },
  checkouts: { t: "IC", dica: "Checkouts iniciados (Meta)" },
  cpi: { t: "Custo/IC", dica: "Gasto ÷ checkouts iniciados" },
  cpc: { t: "CPC" },
  ctr: { t: "CTR", dica: "Cliques no link ÷ impressões" },
  ctr_todos: { t: "CTR (todos)", dica: "Todos os cliques ÷ impressões" },
  cpm: { t: "CPM" },
  impressoes: { t: "Impressões" },
  compras_meta: { t: "Compras (Meta)", dica: "Compras que a própria Meta atribuiu, no dia da compra (inclui quem passou pelo WhatsApp)" },
  valor_meta: { t: "Valor de conversão (Meta)", dica: "Valor das compras atribuídas pela Meta" },
  roas_meta: { t: "ROAS (Meta)", dica: "Valor de conversão (Meta) ÷ gasto" },
};

/** Uma coluna escolhida; `t` só existe quando o título foi trocado. */
export type Coluna = { k: string; t?: string };
export type Conjunto = { id: string; nome: string; colunas: Coluna[] };

export const CONJUNTOS_FIXOS: Conjunto[] = [
  {
    id: "padrao",
    nome: "Padrão",
    colunas: [
      "status", "n_anuncios", "orcamento", "vendas", "cpa", "gasto", "fat", "lucro", "roas", "margem", "roi", "pix_gerados",
      "conv_pix", "cliques_link", "lp_views", "conexao", "cpv", "checkouts", "cpi", "cpc", "ctr", "cpm", "impressoes",
    ].map((k) => ({ k })),
  },
  {
    id: "curso-kevones",
    nome: "Curso Kevones",
    colunas: [
      { k: "veiculacao" },
      { k: "ctr_todos" },
      { k: "lp_views", t: "Visualizações da página de destino" },
      { k: "cpv", t: "Custo por visualização da página de destino" },
      { k: "checkouts", t: "Finalizações de compra iniciadas" },
      { k: "cpi", t: "Custo por finalização de compra" },
      { k: "orcamento" },
      { k: "vendas", t: "Compras" },
      { k: "cpa", t: "Custo por compra" },
      { k: "gasto", t: "Valor gasto" },
      { k: "bruto", t: "Valor de conversão da compra" },
      { k: "roas_compras" },
      { k: "grana" },
    ],
  },
];

export const ehFixo = (id: string) => CONJUNTOS_FIXOS.some((c) => c.id === id);
export const tituloDe = (c: Coluna) => c.t || CATALOGO[c.k]?.t || c.k;

/** Limpa o que veio do navegador ou do banco: só colunas conhecidas, sem repetição, títulos curtos. */
export function limparColunas(v: unknown): Coluna[] {
  if (!Array.isArray(v)) return [];
  const vistas = new Set<string>();
  const out: Coluna[] = [];
  for (const c of v) {
    const k = String(c?.k ?? "");
    if (!Object.hasOwn(CATALOGO, k) || vistas.has(k)) continue;
    vistas.add(k);
    const t = typeof c.t === "string" ? c.t.trim().slice(0, 60) : "";
    out.push(t && t !== CATALOGO[k].t ? { k, t } : { k });
  }
  return out;
}

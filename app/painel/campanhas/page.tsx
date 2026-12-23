import Link from "next/link";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { estaLogado } from "@/lib/auth";
import Topbar from "@/components/Topbar";
import AvisoMeta from "@/components/AvisoMeta";
import { contexto, filtroAds, filtroVendas, impostoMetaPct, impostoPct } from "@/lib/consultas";
import { STATUS_META } from "@/lib/meta-ads";
import { ChaveStatus, EditaOrcamento, RegraOrcamento } from "@/components/Controles";
import { REGRA_HORA_PADRAO, REGRA_VALOR_PADRAO } from "@/lib/regras";
import FiltrosCampanhas from "@/components/FiltrosCampanhas";
import ProdutoCampanhas from "@/components/ProdutoCampanhas";
import Anuncio from "@/components/Anuncio";
import ColunasCampanhas from "@/components/ColunasCampanhas";
import { CATALOGO, tituloDe, type Coluna } from "@/lib/colunas";
import { carregarConjuntos } from "@/lib/colunas-db";
import { brl, intervalo, inteiro, linkCom, num, pct, vezes, type SP } from "@/lib/filtros";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NIVEIS = {
  campanhas: { ads: "campaign", utm: "utm_campaign", titulo: "Campanhas", um: "Campanha", obj: "campanha" },
  conjuntos: { ads: "adset", utm: "utm_medium", titulo: "Conjuntos", um: "Conjunto", obj: "conjunto" },
  anuncios: { ads: "ad", utm: "utm_content", titulo: "Anúncios", um: "Anúncio", obj: "anuncio" },
} as const;
type Nivel = keyof typeof NIVEIS;

type ContAds = { total: number; ativos: number };
type Regra = { ativo: boolean; valor: number; hora: string; ultimo: { dia: string; ok: boolean; msg: string } | null };
type Linha = {
  id: string | null; nome: string; status?: string; statusConfig?: string | null; orcamento?: number | null; tipoOrc?: string | null; pai?: string | null; regra?: Regra; anuncios?: ContAds; n_anuncios?: number;
  gasto: number; impressoes: number; cliques: number; cliques_link: number; lp_views: number; checkouts: number; compras_meta: number; valor_meta: number;
  vendas: number; bruto: number; fat: number; pix_gerados: number; pix_pagos: number; pedidos: number; perdas: number;
};

/** Cartões do celular no conjunto Padrão sem edição (os outros conjuntos seguem a própria lista). */
const CARTAO_PADRAO: Coluna[] = [
  "gasto", "fat", "lucro", "vendas", "roas", "cpa", "cliques_link", "lp_views", "conexao", "checkouts", "cpi", "cpv", "cpc", "ctr", "cpm",
].map((k) => ({ k }));
/** Já aparecem no topo do cartão. */
const NO_TOPO_DO_CARTAO = ["status", "veiculacao", "n_anuncios", "orcamento"];

function metricas(l: Linha) {
  const imposto = Math.round(l.bruto * impostoPct());
  const lucro = l.fat - l.gasto - Math.round(l.gasto * impostoMetaPct()) - imposto;
  return {
    lucro,
    grana: l.bruto - l.gasto,
    roas_compras: l.gasto ? l.bruto / l.gasto : null,
    ctr_todos: l.impressoes ? l.cliques / l.impressoes : null,
    roas_meta: l.gasto ? l.valor_meta / l.gasto : null,
    cpa: l.vendas && l.gasto ? l.gasto / l.vendas : null,
    roas: l.gasto ? l.fat / l.gasto : null,
    margem: l.fat ? lucro / l.fat : null,
    roi: l.gasto ? lucro / l.gasto : null,
    conv_pix: l.pix_gerados ? l.pix_pagos / l.pix_gerados : null,
    cpi: l.checkouts ? l.gasto / l.checkouts : null,
    cpc: l.cliques_link ? l.gasto / l.cliques_link : null,
    ctr: l.impressoes ? l.cliques_link / l.impressoes : null,
    cpm: l.impressoes ? (l.gasto / l.impressoes) * 1000 : null,
    conexao: l.cliques_link ? l.lp_views / l.cliques_link : null,
    cpv: l.lp_views ? l.gasto / l.lp_views : null,
  };
}

export default async function Campanhas({ searchParams }: { searchParams: Promise<SP> }) {
  if (!(await estaLogado())) redirect("/entrar");
  const sp = await searchParams;
  const iv = intervalo(sp);
  const ctx = await contexto(iv, sp);
  const nivel: Nivel = (sp.nivel as Nivel) in NIVEIS ? (sp.nivel as Nivel) : "campanhas";
  const N = NIVEIS[nivel];

  const fv = filtroVendas(iv, sp);
  const fa = filtroAds(iv, sp);
  if (sp.campanha) {
    fa.add((p) => `a.campaign_id = ${p}`, sp.campanha);
    fv.add((p) => `v.utm_campaign ~ ('\\|' || ${p} || '$')`, sp.campanha);
  }
  if (sp.conjunto) {
    fa.add((p) => `a.adset_id = ${p}`, sp.conjunto);
    fv.add((p) => `v.utm_medium ~ ('\\|' || ${p} || '$')`, sp.conjunto);
  }

  // campanhas do período (sem o filtro de produto) com o produto ligado a cada uma
  const faTodas = filtroAds(iv, { ...sp, produto: undefined });
  // todos os anúncios (para contar e para listar os que ainda não gastaram)
  const fo: unknown[] = [];
  let condAds = "";
  if (sp.conta) { fo.push(sp.conta); condAds += ` AND ad.conta = $${fo.length}`; }
  if (sp.produto) { fo.push(sp.produto); condAds += ` AND cj.pai_id IN (SELECT campaign_id FROM campanha_produto_efetivo WHERE checkout_id = $${fo.length})`; }
  const [ads, vendas, objs, nomesFiltro, ligacoes, regras, todosAds, conj] = await Promise.all([
    sql.query(
      `SELECT a.${N.ads}_id AS id, max(a.${N.ads}_name) AS nome,
              sum(a.gasto) AS gasto, sum(a.impressoes) AS impressoes, sum(a.cliques) AS cliques,
              sum(a.cliques_link) AS cliques_link, sum(a.lp_views) AS lp_views, sum(a.checkouts) AS checkouts,
              sum(a.compras_meta) AS compras_meta, sum(a.valor_meta) AS valor_meta
       FROM ads_diario a WHERE ${fa.where} GROUP BY 1`, fa.params),
    sql.query(
      `SELECT substring(v.${N.utm} from '\\|([0-9]+)$') AS id,
              max(regexp_replace(v.${N.utm}, '\\|[0-9]+$', '')) AS nome,
              count(*) FILTER (WHERE v.status='paid') AS vendas,
              coalesce(sum(v.valor) FILTER (WHERE v.status='paid'),0) AS bruto,
              coalesce(sum(v.valor - v.taxa) FILTER (WHERE v.status='paid'),0) AS fat,
              count(*) FILTER (WHERE v.metodo='pix') AS pix_gerados,
              count(*) FILTER (WHERE v.metodo='pix' AND v.pago_em IS NOT NULL) AS pix_pagos,
              count(*) AS pedidos,
              count(*) FILTER (WHERE v.status IN ('refunded','chargedback')) AS perdas
       FROM vendas v WHERE ${fv.where} GROUP BY 1`, fv.params),
    sql.query(`SELECT id, nome, status, status_config, orcamento, tipo_orcamento, pai_id, conta FROM meta_objetos WHERE nivel = $1`, [N.obj]),
    sql.query(`SELECT id, nome FROM meta_objetos WHERE id = ANY($1)`, [[sp.campanha, sp.conjunto].filter(Boolean)]),
    nivel === "campanhas" && !sp.campanha
      ? sql.query(
          `SELECT a.campaign_id AS id, max(a.campaign_name) AS nome, sum(a.gasto) AS gasto,
                  max(e.checkout_id) AS produto, bool_or(coalesce(e.manual, false)) AS manual
           FROM ads_diario a LEFT JOIN campanha_produto_efetivo e ON e.campaign_id = a.campaign_id
           WHERE ${faTodas.where} AND a.campaign_id IS NOT NULL
           GROUP BY 1 HAVING sum(a.gasto) > 0 ORDER BY sum(a.gasto) DESC`, faTodas.params)
      : Promise.resolve([]),
    sql.query(`SELECT objeto_id, ativo, valor, hora, ultimo_dia::text AS ultimo_dia, ultimo_em, ultimo_ok, ultimo_msg FROM regras_orcamento`),
    sql.query(
      `SELECT ad.id, ad.nome, ad.status, ad.status_config, ad.pai_id AS adset_id, cj.pai_id AS campaign_id
       FROM meta_objetos ad LEFT JOIN meta_objetos cj ON cj.id = ad.pai_id
       WHERE ad.nivel = 'anuncio' AND coalesce(ad.status, '') NOT IN ('DELETED', 'ARCHIVED')${condAds}`, fo),
    carregarConjuntos(),
  ]);
  type AdObj = { id: string; nome: string; status: string | null; status_config: string | null; adset_id: string | null; campaign_id: string | null };
  const listaAds = todosAds as AdObj[];
  // quantos anúncios cada conjunto / campanha tem (total e veiculando)
  const contAds = new Map<string, ContAds>();
  for (const a of listaAds) {
    for (const pai of [a.adset_id, a.campaign_id]) {
      if (!pai) continue;
      const c = contAds.get(pai) || { total: 0, ativos: 0 };
      c.total++;
      if (a.status === "ACTIVE") c.ativos++;
      contAds.set(pai, c);
    }
  }
  // anúncios dentro do filtro atual (campanha / conjunto)
  const escopoAds = listaAds.filter((a) => (!sp.campanha || a.campaign_id === sp.campanha) && (!sp.conjunto || a.adset_id === sp.conjunto));
  const resumoAds = {
    total: escopoAds.length,
    veiculando: escopoAds.filter((a) => a.status === "ACTIVE").length,
    analise: escopoAds.filter((a) => a.status === "IN_PROCESS" || a.status === "PENDING_REVIEW").length,
    problema: escopoAds.filter((a) => ["DISAPPROVED", "WITH_ISSUES", "PENDING_BILLING_INFO"].includes(a.status || "")).length,
    acimaPausado: escopoAds.filter((a) => a.status_config === "ACTIVE" && (a.status === "CAMPAIGN_PAUSED" || a.status === "ADSET_PAUSED")).length,
    pausados: escopoAds.filter((a) => (a.status_config || a.status) === "PAUSED").length,
  };
  const regraMap = new Map((regras as any[]).map((r) => [r.objeto_id, r]));
  const listaLigacoes = (ligacoes as any[]).map((c) => ({
    id: c.id, nome: c.nome || c.id, gasto: brl(c.gasto), produto: c.produto ?? null, manual: !!c.manual,
  }));
  const semProduto = listaLigacoes.filter((c) => c.produto === null);

  const mapa = new Map<string, Linha>();
  const vazio = (id: string | null, nome: string): Linha => ({
    id, nome, gasto: 0, impressoes: 0, cliques: 0, cliques_link: 0, lp_views: 0, checkouts: 0, compras_meta: 0, valor_meta: 0,
    vendas: 0, bruto: 0, fat: 0, pix_gerados: 0, pix_pagos: 0, pedidos: 0, perdas: 0,
  });
  for (const r of ads as any[]) {
    const l = vazio(r.id, r.nome || r.id);
    for (const k of ["gasto", "impressoes", "cliques", "cliques_link", "lp_views", "checkouts", "compras_meta", "valor_meta"] as const) l[k] = num(r[k]);
    mapa.set(r.id, l);
  }
  for (const r of vendas as any[]) {
    const chave = r.id || "__sem__";
    const l = mapa.get(chave) || vazio(r.id, r.id ? r.nome || r.id : "(sem UTM / não identificado)");
    for (const k of ["vendas", "bruto", "fat", "pix_gerados", "pix_pagos", "pedidos", "perdas"] as const) l[k] = num(r[k]);
    if (!mapa.has(chave)) mapa.set(chave, l);
  }
  // na aba Anúncios, mostra também os que ainda não gastaram no período (ex.: cópias novas):
  // todos quando há campanha/conjunto escolhido; senão só os ligados
  if (nivel === "anuncios") {
    for (const a of escopoAds) {
      if (mapa.has(a.id)) continue;
      if (sp.campanha || sp.conjunto || a.status_config === "ACTIVE") mapa.set(a.id, vazio(a.id, a.nome || a.id));
    }
  }
  // nas abas Campanhas e Conjuntos, mostra também as ligadas que ainda não gastaram no período
  // (ex.: campanha nova esperando entrar em veiculação); com campanha escolhida, mostra todos os conjuntos dela
  if (nivel !== "anuncios") {
    const prodDe = new Map<string, string>();
    if (sp.produto) {
      const ef = (await sql.query(`SELECT campaign_id, checkout_id FROM campanha_produto_efetivo`)) as any[];
      for (const e of ef) prodDe.set(String(e.campaign_id), String(e.checkout_id ?? ""));
    }
    for (const o of objs as any[]) {
      if (mapa.has(o.id)) continue;
      if (["DELETED", "ARCHIVED"].includes(o.status || "")) continue;
      if (sp.conta && o.conta !== sp.conta) continue;
      const campId = nivel === "campanhas" ? o.id : o.pai_id;
      if (nivel === "conjuntos" && sp.campanha && o.pai_id !== sp.campanha) continue;
      // filtro de produto: entra se a campanha é desse produto ou ainda não tem produto ligado (sem vendas ainda)
      if (sp.produto && prodDe.has(campId) && prodDe.get(campId) !== sp.produto) continue;
      const mostrar = (o.status_config || o.status) === "ACTIVE" || (nivel === "conjuntos" && !!sp.campanha);
      if (mostrar) mapa.set(o.id, vazio(o.id, o.nome || o.id));
    }
  }
  const objMap = new Map((objs as any[]).map((o) => [o.id, o]));
  for (const l of mapa.values()) {
    const o = l.id ? objMap.get(l.id) : null;
    if (o) {
      l.status = o.status;
      l.statusConfig = o.status_config;
      l.orcamento = o.orcamento;
      l.tipoOrc = o.tipo_orcamento;
      const r = regraMap.get(l.id!);
      l.regra = {
        ativo: !!r?.ativo,
        valor: r ? Number(r.valor) : REGRA_VALOR_PADRAO,
        hora: r?.hora || REGRA_HORA_PADRAO,
        ultimo: r?.ultimo_dia && r?.ultimo_em ? { dia: r.ultimo_dia, ok: !!r.ultimo_ok, msg: r.ultimo_msg || "" } : null,
      };
      if (o.nome) l.nome = o.nome;
    }
    if (nivel !== "anuncios" && l.id) {
      l.anuncios = contAds.get(l.id) || { total: 0, ativos: 0 };
      l.n_anuncios = l.anuncios.ativos;
    }
  }

  // filtros da lista
  const ativa = (l: Linha) => !!l.id && !!l.status && (l.statusConfig || l.status) === "ACTIVE";
  const busca = (sp.busca || "").trim().toLowerCase();
  const todas = [...mapa.values()];
  const filtradas = todas.filter((l) => {
    if (sp.st === "ativas" && !ativa(l)) return false;
    if (sp.st === "pausadas" && (!l.id || !l.status || ativa(l))) return false;
    if (sp.st === "gasto" && !(l.gasto > 0)) return false;
    const lucro = metricas(l).lucro;
    if (sp.res === "vendas" && !(l.vendas > 0)) return false;
    if (sp.res === "lucro" && !(lucro > 0)) return false;
    if (sp.res === "prejuizo" && !(lucro < 0)) return false;
    if (sp.res === "sem-venda" && !(l.gasto > 0 && l.vendas === 0)) return false;
    if (busca && !`${l.nome} ${l.id || ""}`.toLowerCase().includes(busca)) return false;
    return true;
  });

  const ord = sp.ordem || "gasto";
  const desc = sp.dir !== "asc";
  const valorOrd = (l: Linha) => {
    const m = metricas(l) as any;
    const v = ord in m ? m[ord] : (l as any)[ord];
    return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
  };
  // itens sem valor (ex.: CPA sem vendas) sempre no fim, nas duas direções
  const linhas = filtradas.sort((a, b) => {
    const va = valorOrd(a), vb = valorOrd(b);
    if (va == null && vb == null) return b.gasto - a.gasto;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (desc ? vb - va : va - vb) || b.fat - a.fat;
  });

  const tot = linhas.reduce((acc, l) => {
    for (const k of ["gasto", "impressoes", "cliques", "cliques_link", "lp_views", "checkouts", "compras_meta", "valor_meta", "vendas", "bruto", "fat", "pix_gerados", "pix_pagos", "pedidos", "perdas"] as const) acc[k] += l[k];
    return acc;
  }, vazio(null, "Total"));
  if (nivel !== "anuncios") {
    tot.anuncios = linhas.reduce((s, l) => ({ total: s.total + (l.anuncios?.total || 0), ativos: s.ativos + (l.anuncios?.ativos || 0) }), { total: 0, ativos: 0 });
  }
  const colunas = conj.ativo.colunas.filter((c) => nivel !== "anuncios" || c.k !== "n_anuncios");
  const padraoOriginal = conj.ativo.id === "padrao" && !conj.editados.includes("padrao");
  const colunasCartao = padraoOriginal ? CARTAO_PADRAO : colunas.filter((c) => !NO_TOPO_DO_CARTAO.includes(c.k));
  const an = nivel === "anuncios" ? { de: iv.deDia, ate: iv.ateDia } : null;

  const manter = { st: sp.st, res: sp.res, ordem: sp.ordem, dir: sp.dir };
  const nomeFiltro = (id?: string) => (id ? (nomesFiltro as any[]).find((o) => o.id === id)?.nome || id : "");
  const drill = (l: Linha) =>
    !l.id ? null
      : nivel === "campanhas" ? linkCom("/painel/campanhas", sp, { ...manter, nivel: "conjuntos", campanha: l.id })
      : nivel === "conjuntos" ? linkCom("/painel/campanhas", sp, { ...manter, nivel: "anuncios", campanha: sp.campanha, conjunto: l.id })
      : null;
  const ordLink = (k: string) =>
    linkCom("/painel/campanhas", sp, { st: sp.st, res: sp.res, busca: sp.busca, nivel, campanha: sp.campanha, conjunto: sp.conjunto, ordem: k, dir: ord === k && desc ? "asc" : undefined });

  return (
    <>
      <Topbar titulo="Campanhas" produtos={ctx.produtos} contas={ctx.contas} />
      <AvisoMeta erro={ctx.erroMeta} ultima={ctx.ultimaMeta} />

      <div className="abas">
        {(Object.keys(NIVEIS) as Nivel[]).map((k) => (
          <Link key={k} className={k === nivel ? "on" : ""}
            href={linkCom("/painel/campanhas", sp, { ...manter, nivel: k, campanha: k === "campanhas" ? undefined : sp.campanha, conjunto: k === "anuncios" ? sp.conjunto : undefined })}>
            {NIVEIS[k].titulo}
            {k === "anuncios" && resumoAds.total > 0 && <span className="cont">{resumoAds.total}</span>}
          </Link>
        ))}
        {(sp.campanha || sp.conjunto) && (
          <span className="trilha">
            {sp.campanha && <>Campanha: <b>{nomeFiltro(sp.campanha)}</b></>}
            {sp.conjunto && <> › Conjunto: <b>{nomeFiltro(sp.conjunto)}</b></>}
            <Link href={linkCom("/painel/campanhas", sp, { ...manter, nivel })}>✕ limpar</Link>
          </span>
        )}
      </div>

      {sp.produto && semProduto.length > 0 && (
        <div className="aviso">
          ⚠️ {semProduto.length} campanha{semProduto.length > 1 ? "s" : ""} com gasto no período ainda sem produto
          ({brl((ligacoes as any[]).filter((c) => c.produto == null).reduce((s, c) => s + num(c.gasto), 0))}) não {semProduto.length > 1 ? "entram" : "entra"} neste filtro.
          Defina o produto em &quot;Produto de cada campanha&quot;, no fim da página.
        </div>
      )}

      {nivel === "anuncios" && resumoAds.total > 0 && (
        <div className="an-resumo">
          <span><b>{resumoAds.total}</b> anúncio{resumoAds.total === 1 ? "" : "s"}{sp.conjunto ? " neste conjunto" : sp.campanha ? " nesta campanha" : ""}</span>
          <span className="tag ok">{resumoAds.veiculando} veiculando</span>
          {resumoAds.analise > 0 && <span className="tag wait">{resumoAds.analise} em análise</span>}
          {resumoAds.problema > 0 && <span className="tag bad">{resumoAds.problema} com problema</span>}
          {resumoAds.acimaPausado > 0 && <span className="tag muted" title="Ligados, mas a campanha ou o conjunto está pausado">{resumoAds.acimaPausado} parados pelo nível acima</span>}
          {resumoAds.pausados > 0 && <span className="tag muted">{resumoAds.pausados} pausado{resumoAds.pausados === 1 ? "" : "s"}</span>}
        </div>
      )}

      <FiltrosCampanhas total={todas.length} mostrando={linhas.length} />
      <ColunasCampanhas conjuntos={conj.conjuntos} ativo={conj.ativo.id} editados={conj.editados} />

      <section className="box sem-pad tabela-desktop">
        <div className="scroll">
          <table className={`tabela-camp${padraoOriginal ? "" : " titulos-longos"}`}>
            <thead>
              <tr>
                <th className="fixa">{N.um}</th>
                {colunas.map((c) => (
                  <th key={c.k} title={CATALOGO[c.k].dica} className={CATALOGO[c.k].semOrdem ? "l" : undefined}>
                    {CATALOGO[c.k].semOrdem ? tituloDe(c) : (
                      <Link href={ordLink(c.k)} className={ord === c.k ? "ord on" : "ord"}>
                        {tituloDe(c)}{ord === c.k ? (desc ? " ↓" : " ↑") : ""}
                      </Link>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {linhas.length === 0 && <tr><td colSpan={colunas.length + 1} className="vazio">{todas.length ? "Nenhum item com esses filtros." : "Nenhum dado no período."}</td></tr>}
              {linhas.map((l) => <LinhaTabela key={l.id || "sem"} l={l} link={drill(l)} an={an} colunas={colunas} />)}
            </tbody>
            {linhas.length > 0 && (
              <tfoot><LinhaTabela l={tot} link={null} total colunas={colunas} /></tfoot>
            )}
          </table>
        </div>
      </section>
      <section className="cartoes-camp">
        {linhas.length === 0 && <p className="vazio">{todas.length ? "Nenhum item com esses filtros." : "Nenhum dado no período."}</p>}
        {linhas.map((l) => {
          const link = drill(l);
          return (
            <div key={l.id || "sem"} className="ccard">
              <div className="ccard-top">
                <div className="ccard-nome">
                  {link ? <Link href={link}>{l.nome}</Link> : an && l.id ? <Anuncio id={l.id} nome={l.nome} {...an} /> : <b>{l.nome}</b>}
                  {an && l.id && <Anuncio id={l.id} nome={l.nome} {...an} modo="duplicar" />}
                  {l.anuncios && <small className="muted"> · {l.anuncios.ativos}/{l.anuncios.total} anúncios</small>}
                </div>
                {l.id && l.status && <StatusCelula l={l} stTxt={(STATUS_META[l.status] || [l.status])[0]} stCls={(STATUS_META[l.status] || [l.status, "muted"])[1]} />}
              </div>
              {l.id && l.orcamento && l.tipoOrc ? (
                <div className="ccard-orc">Orçamento <span><EditaOrcamento id={l.id} valor={Number(l.orcamento)} tipo={l.tipoOrc} />{l.tipoOrc === "diario" && l.regra && <RegraOrcamento id={l.id} {...l.regra} atual={Number(l.orcamento)} />}</span></div>
              ) : null}
              <div className="ccard-grade">
                {colunasCartao.map((c) => {
                  const v = valorColuna(c.k, l);
                  return <div key={c.k}><span>{padraoOriginal && c.k === "gasto" ? "Gasto" : tituloDe(c)}</span><b className={v.cor}>{v.txt}</b></div>;
                })}
              </div>
            </div>
          );
        })}
      </section>
      <p className="nota">
        Gasto, impressões, cliques e IC vêm da Meta Ads; vendas, faturamento e PIX vêm da Wiapy, ligados pelo ID no final de cada UTM
        (ex.: <code>Campanha X|1201…</code>). <b>Conexão</b> = visitas ÷ cliques: abaixo de 50% indica página lenta ou link com problema. Clique no nome para descer de nível; na aba Anúncios, o nome abre os detalhes e ⧉ duplica.
      </p>
      {nivel === "campanhas" && !sp.campanha && (
        <ProdutoCampanhas campanhas={listaLigacoes} produtos={ctx.produtos} semProduto={semProduto.length} aberto={!!sp.produto && semProduto.length > 0} />
      )}
    </>
  );
}

/** Texto e cor de uma coluna numérica (tabela e cartões). */
function valorColuna(k: string, l: Linha): { txt: string; cor?: string; forte?: boolean } {
  const m = metricas(l);
  const sinal = (v: number | null) => (v == null ? "" : v >= 0 ? "verde" : "vermelho");
  const corRoas = (v: number | null) => (v == null ? "" : v >= 2 ? "verde" : v >= 1 ? "amarelo" : "vermelho");
  const dinheiro = (v: number | null) => (v != null ? brl(v) : "—");
  switch (k) {
    case "vendas": return { txt: inteiro(l.vendas), forte: true };
    case "cpa": return { txt: dinheiro(m.cpa) };
    case "gasto": return { txt: brl(l.gasto) };
    case "fat": return { txt: brl(l.fat), forte: true };
    case "bruto": return { txt: brl(l.bruto), forte: true };
    case "lucro": return { txt: brl(m.lucro), cor: sinal(l.gasto || l.fat ? m.lucro : null) };
    case "grana": return { txt: brl(m.grana), cor: sinal(l.gasto || l.bruto ? m.grana : null), forte: true };
    case "roas": return { txt: vezes(l.fat, l.gasto), cor: corRoas(m.roas) };
    case "roas_compras": return { txt: vezes(l.bruto, l.gasto), cor: corRoas(m.roas_compras) };
    case "margem": return { txt: m.margem != null ? pct(m.lucro, l.fat) : "—" };
    case "roi": return { txt: m.roi != null ? pct(m.lucro, l.gasto, 0) : "—", cor: sinal(m.roi) };
    case "pix_gerados": return { txt: inteiro(l.pix_gerados) };
    case "conv_pix": return { txt: pct(l.pix_pagos, l.pix_gerados) };
    case "cliques_link": return { txt: inteiro(l.cliques_link) };
    case "cliques": return { txt: inteiro(l.cliques) };
    case "lp_views": return { txt: inteiro(l.lp_views) };
    case "conexao": return { txt: pct(l.lp_views, l.cliques_link, 0), cor: corConexao(m.conexao) };
    case "cpv": return { txt: dinheiro(m.cpv) };
    case "checkouts": return { txt: inteiro(l.checkouts) };
    case "cpi": return { txt: dinheiro(m.cpi) };
    case "cpc": return { txt: dinheiro(m.cpc) };
    case "ctr": return { txt: pct(l.cliques_link, l.impressoes, 2) };
    case "ctr_todos": return { txt: pct(l.cliques, l.impressoes, 2) };
    case "cpm": return { txt: dinheiro(m.cpm) };
    case "impressoes": return { txt: inteiro(l.impressoes) };
    case "compras_meta": return { txt: inteiro(l.compras_meta), forte: true };
    case "valor_meta": return { txt: brl(l.valor_meta) };
    case "roas_meta": return { txt: vezes(l.valor_meta, l.gasto), cor: corRoas(m.roas_meta) };
    default: return { txt: "—" };
  }
}

function LinhaTabela({ l, link, total, an, colunas }: { l: Linha; link: string | null; total?: boolean; an?: { de: string; ate: string } | null; colunas: Coluna[] }) {
  const [stTxt, stCls] = l.status ? STATUS_META[l.status] || [l.status, "muted"] : ["—", ""];
  const celula = (k: string) => {
    if (k === "status" || k === "veiculacao") return <td key={k} className="st">{total ? "" : <StatusCelula l={l} stTxt={stTxt} stCls={stCls} completo={k === "veiculacao"} />}</td>;
    if (k === "n_anuncios") {
      const n = l.anuncios && <><b>{l.anuncios.ativos}</b><small>/ {l.anuncios.total}</small></>;
      return <td key={k} className="n-ads" title="veiculando / total">{n ? (link ? <Link href={link}>{n}</Link> : n) : "—"}</td>;
    }
    if (k === "orcamento") {
      return (
        <td key={k}>{!total && l.id && l.orcamento && l.tipoOrc ? (
          <>
            <EditaOrcamento id={l.id} valor={Number(l.orcamento)} tipo={l.tipoOrc} />
            {l.tipoOrc === "diario" && l.regra && <RegraOrcamento id={l.id} {...l.regra} atual={Number(l.orcamento)} />}
          </>
        ) : "—"}</td>
      );
    }
    const v = valorColuna(k, l);
    return <td key={k} className={v.cor}>{v.forte ? <b>{v.txt}</b> : v.txt}</td>;
  };
  return (
    <tr className={total ? "total" : ""}>
      <td className="fixa nome">
        {link ? <Link href={link}>{l.nome}</Link> : !total && an && l.id ? <Anuncio id={l.id} nome={l.nome} {...an} /> : l.nome}
        {!total && an && l.id && <Anuncio id={l.id} nome={l.nome} {...an} modo="duplicar" />}
        {!total && l.id && <small>{l.id}</small>}
      </td>
      {colunas.map((c) => celula(c.k))}
    </tr>
  );
}

function StatusCelula({ l, stTxt, stCls, completo }: { l: Linha; stTxt: string; stCls: string; completo?: boolean }) {
  if (!l.id || !l.status) return <>—</>;
  // excluído / arquivado na Meta: não dá mais para ligar, só mostra o status (os dados do período continuam)
  if (l.status === "DELETED" || l.status === "ARCHIVED") return <span className={`tag ${stCls}`}>{stTxt}</span>;
  const ligado = (l.statusConfig || l.status) === "ACTIVE";
  // ligada na Meta, mas com todos os conjuntos/anúncios desligados: na prática não está rodando
  const semVeicular = l.status === "ACTIVE" && !!l.anuncios && l.anuncios.ativos === 0;
  const mostraTag = completo ? !semVeicular : !(l.status === "ACTIVE" || (l.status === "PAUSED" && !ligado));
  return (
    <span className="st-wrap">
      <ChaveStatus id={l.id} ativo={ligado} nome={l.nome} />
      {mostraTag && <span className={`tag ${stCls}`}>{stTxt}</span>}
      {semVeicular && <span className="tag wait" title="Ligada, mas nenhum anúncio dentro dela está veiculando">Sem anúncio rodando</span>}
    </span>
  );
}

/** Conexão (visitas ÷ cliques): verde ≥ 70%, amarelo 50–70%, vermelho < 50% */
function corConexao(v: number | null) {
  if (v == null) return "";
  return v >= 0.7 ? "verde" : v >= 0.5 ? "amarelo" : "vermelho";
}

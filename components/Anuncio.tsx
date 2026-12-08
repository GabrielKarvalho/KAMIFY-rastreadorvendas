"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const int = (n: number) => n.toLocaleString("pt-BR");
const pct = (a: number, b: number, casas = 1) => (b > 0 ? ((a / b) * 100).toFixed(casas).replace(".", ",") + "%" : "—");
const dataBR = (s?: string | null) =>
  s ? new Date(s).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const diaBR = (d: string) => d.split("-").reverse().slice(0, 2).join("/");

const STATUS: Record<string, [string, string]> = {
  ACTIVE: ["Ativo", "ok"], PAUSED: ["Pausado", "muted"], CAMPAIGN_PAUSED: ["Campanha pausada", "muted"],
  ADSET_PAUSED: ["Conjunto pausado", "muted"], IN_PROCESS: ["Em análise", "wait"], PENDING_REVIEW: ["Em análise", "wait"],
  WITH_ISSUES: ["Com problemas", "bad"], DISAPPROVED: ["Reprovado", "bad"], PENDING_BILLING_INFO: ["Pagamento pendente", "bad"],
};

type Detalhe = {
  ok: boolean; erro?: string; id: string; nome: string; status: string | null; statusConfig: string | null;
  campanha: { id: string; nome: string; objetivo?: string | null } | null;
  conjunto: { id: string; nome: string } | null;
  irmaos: { total: number; ativos: number } | null;
  erroMeta: string | null;
  meta: null | {
    criado: string | null; atualizado: string | null; previa: string | null; gerenciador: string | null;
    facebook: string | null; instagram: string | null; imagem: string | null; formato: string; cta: string | null;
    titulos: string[]; textos: string[]; links: string[]; urlTags: string | null; problemas: string[]; erroCriativo: string | null;
  };
  periodo: { de: string; ate: string; lucro: number; tot: Record<string, number>; dias: Record<string, any>[] };
  conjuntos: { id: string; nome: string; campanha: string | null; ativo: boolean }[];
};

/**
 * Nome do anúncio clicável: abre uma gaveta com tudo sobre ele e a opção de duplicar.
 * `modo="duplicar"` mostra só o ícone ⧉ e abre direto na aba Duplicar.
 */
export default function Anuncio({ id, nome, de, ate, modo }: { id: string; nome: string; de: string; ate: string; modo?: "duplicar" }) {
  const [aberto, setAberto] = useState(false);
  const fechar = useCallback(() => setAberto(false), []);
  return (
    <>
      {modo === "duplicar" ? (
        <button type="button" className="an-dup-btn" title="Duplicar anúncio" aria-label={`Duplicar ${nome}`} onClick={() => setAberto(true)}>⧉</button>
      ) : (
        <button type="button" className="an-nome" title="Ver detalhes do anúncio" onClick={() => setAberto(true)}>{nome}</button>
      )}
      {aberto && createPortal(<Gaveta id={id} de={de} ate={ate} abaInicial={modo === "duplicar" ? "duplicar" : "detalhes"} fechar={fechar} />, document.body)}
    </>
  );
}

function Gaveta({ id, de, ate, abaInicial, fechar }: { id: string; de: string; ate: string; abaInicial: "detalhes" | "duplicar"; fechar: () => void }) {
  const [d, setD] = useState<Detalhe | null>(null);
  const [erro, setErro] = useState("");
  const [aba, setAba] = useState(abaInicial);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/meta/anuncio?id=${id}&de=${de}&ate=${ate}`)
      .then((r) => r.json())
      .then((j) => { if (vivo) (j.ok ? setD(j) : setErro(j.erro || "falhou")); })
      .catch(() => vivo && setErro("erro de rede"));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && fechar();
    window.addEventListener("keydown", esc);
    document.body.style.overflow = "hidden";
    return () => { vivo = false; window.removeEventListener("keydown", esc); document.body.style.overflow = ""; };
  }, [id, de, ate, fechar]);

  const [stTxt, stCls] = d?.status ? STATUS[d.status] || [d.status, "muted"] : ["", ""];

  return (
    <div className="gaveta-fundo" onClick={fechar}>
      <aside className="gaveta" role="dialog" aria-modal="true" aria-label="Detalhes do anúncio" onClick={(e) => e.stopPropagation()}>
        <header className="gv-topo">
          <div>
            <small>Anúncio</small>
            <h3>{d?.nome || "Carregando…"}</h3>
            {d && (
              <div className="gv-sub">
                {stTxt && <span className={`tag ${stCls}`}>{stTxt}</span>}
                <span className="muted">ID {id}</span>
              </div>
            )}
          </div>
          <button type="button" className="gv-fechar" onClick={fechar} aria-label="Fechar">✕</button>
        </header>
        <div className="gv-abas">
          <button type="button" className={aba === "detalhes" ? "on" : ""} onClick={() => setAba("detalhes")}>Detalhes</button>
          <button type="button" className={aba === "duplicar" ? "on" : ""} onClick={() => setAba("duplicar")}>⧉ Duplicar</button>
        </div>
        <div className="gv-corpo">
          {erro && <p className="ctrl-erro grande">{erro}</p>}
          {!d && !erro && <p className="muted">Buscando dados na Meta…</p>}
          {d && aba === "detalhes" && <Detalhes d={d} />}
          {d && aba === "duplicar" && <Duplicar d={d} />}
        </div>
      </aside>
    </div>
  );
}

function Detalhes({ d }: { d: Detalhe }) {
  const m = d.meta;
  const t = d.periodo.tot;
  const [abrirTexto, setAbrirTexto] = useState(false);
  const roas = t.gasto ? t.fat / t.gasto : null;
  const kpis: [string, string, string?][] = [
    ["Gasto", brl(t.gasto)],
    ["Vendas", int(t.vendas)],
    ["Faturamento", brl(t.fat)],
    ["Lucro", brl(d.periodo.lucro), t.gasto || t.fat ? (d.periodo.lucro >= 0 ? "verde" : "vermelho") : ""],
    ["ROAS", roas != null ? roas.toFixed(2).replace(".", ",") + "x" : "—", roas == null ? "" : roas >= 2 ? "verde" : roas >= 1 ? "amarelo" : "vermelho"],
    ["CPA", t.vendas && t.gasto ? brl(t.gasto / t.vendas) : "—"],
    ["CTR", pct(t.cliques, t.impressoes, 2)],
    ["CPC", t.cliques ? brl(t.gasto / t.cliques) : "—"],
    ["Conexão", pct(t.visitas, t.cliques, 0)],
  ];
  return (
    <>
      {m && m.problemas.length > 0 && (
        <div className="aviso bad gv-problemas">
          <b>⚠️ A Meta apontou problemas</b>
          <ul>{m.problemas.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
      {d.erroMeta && <p className="ctrl-erro grande">Não deu para ler o criativo na Meta: {d.erroMeta}</p>}

      {m && (
        <div className="gv-criativo">
          <div className="gv-midia">
            {m.imagem ? <img src={m.imagem} alt="Criativo do anúncio" loading="lazy" referrerPolicy="no-referrer" /> : <span className="muted">sem imagem</span>}
            {m.formato.startsWith("Vídeo") && <span className="gv-play">▶</span>}
          </div>
          <div className="gv-links">
            {m.previa && <a href={m.previa} target="_blank" rel="noreferrer">👁 Ver prévia</a>}
            {m.facebook && <a href={m.facebook} target="_blank" rel="noreferrer">Post no Facebook</a>}
            {m.instagram && <a href={m.instagram} target="_blank" rel="noreferrer">Post no Instagram</a>}
            {m.gerenciador && <a href={m.gerenciador} target="_blank" rel="noreferrer">Abrir no Gerenciador ↗</a>}
          </div>
        </div>
      )}

      <h4 className="gv-tit">Resultado de {diaBR(d.periodo.de)}{d.periodo.de !== d.periodo.ate ? ` a ${diaBR(d.periodo.ate)}` : ""}</h4>
      <div className="gv-kpis">
        {kpis.map(([k, v, c]) => <div key={k}><span>{k}</span><b className={c}>{v}</b></div>)}
      </div>

      <dl className="gv-info">
        <dt>Campanha</dt><dd>{d.campanha?.nome || "—"}</dd>
        <dt>Conjunto</dt>
        <dd>
          {d.conjunto?.nome || "—"}
          {d.irmaos && <small>{d.irmaos.total} anúncio{d.irmaos.total === 1 ? "" : "s"} neste conjunto · {d.irmaos.ativos} veiculando</small>}
        </dd>
        {m && <><dt>Formato</dt><dd>{m.formato}</dd></>}
        {m?.cta && <><dt>Botão</dt><dd>{m.cta}</dd></>}
        {m && m.titulos.length > 0 && <><dt>Título{m.titulos.length > 1 ? "s" : ""}</dt><dd>{m.titulos.map((x) => <div key={x}>{x}</div>)}</dd></>}
        {m && m.textos.length > 0 && (
          <>
            <dt>Texto{m.textos.length > 1 ? "s" : ""}</dt>
            <dd>
              <div className={`gv-texto${abrirTexto ? " aberto" : ""}`}>
                {m.textos.map((x, i) => <p key={i}>{x}</p>)}
              </div>
              <button type="button" className="gv-mais" onClick={() => setAbrirTexto(!abrirTexto)}>{abrirTexto ? "ver menos" : "ver texto inteiro"}</button>
            </dd>
          </>
        )}
        {m && m.links.length > 0 && <><dt>Link</dt><dd>{m.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer" className="gv-url">{l}</a>)}</dd></>}
        {m && (
          <>
            <dt>UTMs</dt>
            <dd>
              {m.urlTags ? <code className="gv-url">{m.urlTags}</code> : <span className="vermelho">Sem parâmetros de URL — as vendas deste anúncio não serão identificadas.</span>}
              {m.urlTags && !m.urlTags.includes("ad.id") && <small className="amarelo">Sem {"{{ad.id}}"} no utm_content: as vendas não ligam a este anúncio.</small>}
            </dd>
          </>
        )}
        {m && <><dt>Criado</dt><dd>{dataBR(m.criado)}</dd></>}
        {m && <><dt>Alterado</dt><dd>{dataBR(m.atualizado)}</dd></>}
      </dl>

      {d.periodo.dias.length > 1 && (
        <>
          <h4 className="gv-tit">Dia a dia</h4>
          <div className="scroll">
            <table className="gv-dias">
              <thead><tr><th>Dia</th><th>Gasto</th><th>Cliques</th><th>IC</th><th>Vendas</th><th>Fat.</th></tr></thead>
              <tbody>
                {d.periodo.dias.map((x) => (
                  <tr key={x.dia}>
                    <td>{diaBR(x.dia)}</td><td>{brl(x.gasto)}</td><td>{int(x.cliques)}</td><td>{int(x.ic)}</td><td><b>{int(x.vendas)}</b></td><td>{brl(x.fat)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

function Duplicar({ d }: { d: Detalhe }) {
  const router = useRouter();
  const [destino, setDestino] = useState("");
  const [copias, setCopias] = useState(1);
  const [ativo, setAtivo] = useState(false);
  const [sufixo, setSufixo] = useState(" - Cópia");
  const [confirmar, setConfirmar] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const [criados, setCriados] = useState<{ id: string; nome: string }[]>([]);

  const nomes = Array.from({ length: copias }, (_, i) => `${d.nome}${copias > 1 ? `${sufixo} ${i + 1}` : sufixo}`);
  const outros = d.conjuntos.filter((c) => c.id !== d.conjunto?.id);

  const duplicar = async () => {
    setConfirmar(false);
    setCarregando(true);
    setErro("");
    try {
      const r = await fetch("/api/meta/duplicar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: d.id, copias, adsetId: destino || null, status: ativo ? "ACTIVE" : "PAUSED", sufixo }),
      });
      const j = await r.json().catch(() => ({ ok: false, erro: "erro de rede" }));
      if (j.criados?.length) {
        setCriados((c) => [...c, ...j.criados]);
        router.refresh();
      }
      if (j.erro) setErro(j.criados?.length ? `Criadas ${j.criados.length} de ${copias}. Parou em: ${j.erro}` : j.erro);
    } catch (e: any) {
      setErro(e.message);
    } finally {
      setCarregando(false);
    }
  };

  return (
    <div className="gv-dup">
      <p className="muted">
        A cópia leva o mesmo criativo, texto, link e UTMs. Como a UTM usa {"{{ad.id}}"}, as vendas da cópia aparecem separadas na tabela.
      </p>

      <label className="gv-campo">
        Para qual conjunto
        <select value={destino} onChange={(e) => setDestino(e.target.value)}>
          <option value="">Mesmo conjunto{d.conjunto?.nome ? ` (${d.conjunto.nome})` : ""}</option>
          {outros.length > 0 && (
            <optgroup label="Outro conjunto">
              {outros.map((c) => (
                <option key={c.id} value={c.id}>{c.campanha ? `${c.campanha} › ` : ""}{c.nome}{c.ativo ? "" : " (pausado)"}</option>
              ))}
            </optgroup>
          )}
        </select>
      </label>

      <div className="gv-campo">
        Quantas cópias
        <div className="fc-seg">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" className={copias === n ? "on" : ""} onClick={() => setCopias(n)}>{n}</button>
          ))}
        </div>
      </div>

      <div className="gv-campo">
        Status da cópia
        <div className="fc-seg">
          <button type="button" className={!ativo ? "on" : ""} onClick={() => setAtivo(false)}>Pausada</button>
          <button type="button" className={ativo ? "on pausa" : ""} onClick={() => setAtivo(true)}>Já ativa</button>
        </div>
        {ativo && <small className="amarelo">Começa a gastar assim que a Meta aprovar.</small>}
      </div>

      <label className="gv-campo">
        Final do nome
        <input value={sufixo} onChange={(e) => setSufixo(e.target.value)} maxLength={60} />
        <small className="muted">{nomes.slice(0, 2).join(" · ")}{nomes.length > 2 ? " · …" : ""}</small>
      </label>

      {!confirmar ? (
        <button type="button" className="primario gv-acao" disabled={carregando} onClick={() => setConfirmar(true)}>
          {carregando ? "Duplicando…" : `Duplicar ${copias > 1 ? `${copias} vezes` : "anúncio"}`}
        </button>
      ) : (
        <div className="confirma gv-confirma">
          Criar {copias} cópia{copias > 1 ? "s" : ""} {ativo ? "ATIVA" + (copias > 1 ? "S" : "") : "pausada" + (copias > 1 ? "s" : "")}
          {destino ? " em outro conjunto" : ""}?
          <button type="button" className={`sim${ativo ? " perigo" : ""}`} onClick={duplicar}>Sim, duplicar</button>
          <button type="button" onClick={() => setConfirmar(false)}>Não</button>
        </div>
      )}

      {erro && <p className="ctrl-erro grande">{erro}</p>}
      {criados.length > 0 && (
        <div className="aviso ok gv-ok">
          <b>✓ {criados.length} cópia{criados.length > 1 ? "s" : ""} criada{criados.length > 1 ? "s" : ""}</b>
          <ul>{criados.map((c) => <li key={c.id}>{c.nome} <small className="muted">ID {c.id}</small></li>)}</ul>
          <small className="muted">Aparecem na aba Anúncios ao abrir o conjunto {destino ? "de destino" : "deste anúncio"} (pausadas ficam no filtro Todas ou Pausadas).</small>
        </div>
      )}
    </div>
  );
}

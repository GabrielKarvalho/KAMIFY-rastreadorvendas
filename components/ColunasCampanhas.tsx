"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { CATALOGO, ehFixo, tituloDe, type Coluna, type Conjunto } from "@/lib/colunas";

async function enviar(corpo: unknown): Promise<string | null> {
  try {
    const r = await fetch("/api/colunas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
    const j = await r.json();
    return j.ok ? null : j.erro || "falhou";
  } catch {
    return "erro de rede";
  }
}

/** Escolhe o conjunto de colunas da tabela e abre o editor. */
export default function ColunasCampanhas({ conjuntos, ativo, editados }: { conjuntos: Conjunto[]; ativo: string; editados: string[] }) {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [salvando, setSalvando] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [erro, setErro] = useState("");
  const fechar = useCallback(() => setAberto(false), []);
  const atual = conjuntos.find((c) => c.id === ativo) || conjuntos[0];
  const atualizar = () => iniciar(() => router.refresh());

  const usar = async (id: string) => {
    setSalvando(true);
    const e = await enviar({ acao: "usar", id });
    setSalvando(false);
    setErro(e || "");
    if (!e) atualizar();
  };

  return (
    <div className="col-barra">
      <label className="fc-sel">
        Colunas
        <select value={atual.id} disabled={salvando || pendente} onChange={(e) => usar(e.target.value)}>
          {conjuntos.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
      </label>
      <button type="button" className="chip" onClick={() => setAberto(true)}>✎ Editar colunas</button>
      {erro && <span className="ctrl-erro">{erro}</span>}
      {aberto && createPortal(
        <Editor conj={atual} editado={editados.includes(atual.id)} fechar={fechar} pronto={() => { setAberto(false); setErro(""); atualizar(); }} />,
        document.body,
      )}
    </div>
  );
}

function Editor({ conj, editado, fechar, pronto }: { conj: Conjunto; editado: boolean; fechar: () => void; pronto: () => void }) {
  const [nome, setNome] = useState(conj.nome);
  const [cols, setCols] = useState<Coluna[]>(conj.colunas);
  const [arrasta, setArrasta] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const fixo = ehFixo(conj.id);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && fechar();
    window.addEventListener("keydown", esc);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", esc); document.body.style.overflow = ""; };
  }, [fechar]);

  const mover = (de: number, para: number) => setCols((a) => {
    if (de < 0 || para < 0 || para >= a.length || de === para) return a;
    const n = [...a];
    n.splice(para, 0, ...n.splice(de, 1));
    return n;
  });
  const fora = Object.keys(CATALOGO).filter((k) => !cols.some((c) => c.k === k));

  const executar = async (corpo: unknown) => {
    setOcupado(true);
    setErro("");
    const e = await enviar(corpo);
    setOcupado(false);
    if (e) setErro(e);
    else pronto();
  };
  const salvarNovo = () =>
    executar({ acao: "salvar", nome: nome.trim() === conj.nome ? `${conj.nome.slice(0, 32)} (cópia)` : nome, colunas: cols });

  return (
    <div className="gaveta-fundo" onClick={fechar}>
      <aside className="gaveta" role="dialog" aria-modal="true" aria-label="Editar colunas" onClick={(e) => e.stopPropagation()}>
        <header className="gv-topo">
          <div><small>Tabela de campanhas</small><h3>Editar colunas</h3></div>
          <button type="button" className="gv-fechar" onClick={fechar} aria-label="Fechar">✕</button>
        </header>
        <div className="gv-corpo">
          <label className="gv-campo">
            Nome do conjunto
            <input value={nome} maxLength={40} onChange={(e) => setNome(e.target.value)} />
          </label>

          <h4 className="col-tit">Na tabela ({cols.length})</h4>
          <p className="muted col-ajuda">Arraste ou use as setas para mudar a ordem. Clique no título para trocar o nome.</p>
          <ol className="col-lista">
            {cols.map((c, i) => (
              <li
                key={c.k}
                className={arrasta === c.k ? "arrastando" : ""}
                onDragOver={(e) => {
                  if (!arrasta) return;
                  e.preventDefault();
                  if (arrasta !== c.k) mover(cols.findIndex((x) => x.k === arrasta), i);
                }}
                onDrop={(e) => e.preventDefault()}
              >
                <span className="col-pega" draggable aria-hidden="true"
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.k); setArrasta(c.k); }}
                  onDragEnd={() => setArrasta(null)}>⠿</span>
                <span className="col-n">{i + 1}</span>
                <input
                  aria-label={`Título da coluna ${CATALOGO[c.k].t}`}
                  title={CATALOGO[c.k].dica || CATALOGO[c.k].t}
                  value={c.t ?? CATALOGO[c.k].t}
                  maxLength={60}
                  onChange={(e) => setCols((a) => a.map((x) => (x.k === c.k ? { ...x, t: e.target.value } : x)))}
                />
                <button type="button" aria-label={`Subir ${tituloDe(c)}`} disabled={i === 0} onClick={() => mover(i, i - 1)}>↑</button>
                <button type="button" aria-label={`Descer ${tituloDe(c)}`} disabled={i === cols.length - 1} onClick={() => mover(i, i + 1)}>↓</button>
                <button type="button" aria-label={`Remover ${tituloDe(c)}`} onClick={() => setCols((a) => a.filter((x) => x.k !== c.k))}>✕</button>
              </li>
            ))}
          </ol>

          {fora.length > 0 && (
            <>
              <h4 className="col-tit">Adicionar coluna</h4>
              <div className="col-fora">
                {fora.map((k) => (
                  <button key={k} type="button" title={CATALOGO[k].dica} onClick={() => setCols((a) => [...a, { k }])}>+ {CATALOGO[k].t}</button>
                ))}
              </div>
            </>
          )}
        </div>
        <footer className="col-rodape">
          {erro && <p className="ctrl-erro grande">{erro}</p>}
          <button type="button" className="primario" disabled={ocupado || !cols.length || !nome.trim()}
            onClick={() => executar({ acao: "salvar", id: conj.id, nome, colunas: cols })}>{ocupado ? "Salvando…" : "Salvar"}</button>
          <button type="button" className="chip" disabled={ocupado || !cols.length || !nome.trim()} onClick={salvarNovo}>Salvar como novo</button>
          {(!fixo || editado) && (confirmar ? (
            <span className="confirma">
              {fixo ? "Voltar ao original?" : "Excluir conjunto?"}
              <button type="button" className="sim perigo" disabled={ocupado} onClick={() => executar({ acao: "excluir", id: conj.id })}>Sim</button>
              <button type="button" onClick={() => setConfirmar(false)}>Não</button>
            </span>
          ) : (
            <button type="button" className="link-btn" onClick={() => setConfirmar(true)}>{fixo ? "Restaurar original" : "Excluir"}</button>
          ))}
        </footer>
      </aside>
    </div>
  );
}

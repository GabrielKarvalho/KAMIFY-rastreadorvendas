"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const paraCent = (t: string) => Math.round(Number(t.replace(/\./g, "").replace(",", ".")) * 100);

export type RegraUI = {
  id?: number;
  nome: string;
  ativo?: boolean;
  nivel: "anuncio" | "conjunto" | "campanha";
  campanha_id: string;
  nome_contem: string;
  gasto_min: number;
  vendas_max: number;
  periodo: "hoje" | "3d" | "7d";
  respeitar_pix: boolean;
  acao: "pausar" | "avisar";
};

const NOVA: RegraUI = {
  nome: "", nivel: "anuncio", campanha_id: "", nome_contem: "", gasto_min: 3000, vendas_max: 0,
  periodo: "hoje", respeitar_pix: true, acao: "pausar",
};

async function api(body: object) {
  const r = await fetch("/api/regras/gasto", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ ok: false, erro: "erro de rede" }));
  if (!j.ok) throw new Error(j.erro || "falhou");
  return j;
}

/** Formulário de criar / editar uma regra de gasto, com simulação. */
export function EditorRegra({
  inicial, campanhas, aoFechar,
}: { inicial?: RegraUI; campanhas: { id: string; nome: string }[]; aoFechar?: () => void }) {
  const router = useRouter();
  const [r, setR] = useState<RegraUI>(inicial || NOVA);
  const [gastoTxt, setGastoTxt] = useState(((inicial || NOVA).gasto_min / 100).toFixed(2).replace(".", ","));
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const [sim, setSim] = useState<any[] | null>(null);

  const set = (k: keyof RegraUI, v: any) => { setR({ ...r, [k]: v }); setSim(null); };
  const regra = { ...r, gasto_min: paraCent(gastoTxt) };
  const valido = Number.isFinite(regra.gasto_min) && regra.gasto_min >= 100;
  const rotulo = { anuncio: "anúncio", conjunto: "conjunto", campanha: "campanha" }[r.nivel];

  const rodar = async (op: "salvar" | "simular") => {
    setCarregando(true);
    setErro("");
    try {
      const j = await api({ op, regra });
      if (op === "simular") setSim(j.itens);
      else {
        if (!inicial) { setR(NOVA); setGastoTxt("30,00"); setSim(null); }
        aoFechar?.();
        router.refresh();
      }
    } catch (e: any) {
      setErro(e.message);
    } finally {
      setCarregando(false);
    }
  };

  return (
    <div className="rg-editor">
      <div className="rg-frase">
        Se um
        <select value={r.nivel} onChange={(e) => set("nivel", e.target.value)}>
          <option value="anuncio">anúncio</option>
          <option value="conjunto">conjunto</option>
          <option value="campanha">campanha</option>
        </select>
        gastar
        <span className="rg-valor">R$<input inputMode="decimal" value={gastoTxt} onChange={(e) => { setGastoTxt(e.target.value); setSim(null); }} /></span>
        <select value={r.periodo} onChange={(e) => set("periodo", e.target.value)}>
          <option value="hoje">hoje</option>
          <option value="3d">nos últimos 3 dias</option>
          <option value="7d">nos últimos 7 dias</option>
        </select>
        com
        <select value={r.vendas_max} onChange={(e) => set("vendas_max", Number(e.target.value))}>
          <option value={0}>nenhuma venda</option>
          {[1, 2, 3, 5].map((n) => <option key={n} value={n}>até {n} venda{n > 1 ? "s" : ""}</option>)}
        </select>
        →
        <select value={r.acao} onChange={(e) => set("acao", e.target.value)}>
          <option value="pausar">pausar o {rotulo}</option>
          <option value="avisar">só me avisar</option>
        </select>
      </div>

      <div className="rg-filtros">
        <label>Onde
          <select value={r.campanha_id} onChange={(e) => set("campanha_id", e.target.value)}>
            <option value="">Todas as campanhas</option>
            {campanhas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </label>
        <label>Nome do {rotulo} contém <small className="muted">(opcional)</small>
          <input value={r.nome_contem} placeholder="ex.: TESTE" onChange={(e) => set("nome_contem", e.target.value)} />
        </label>
        <label>Nome da regra <small className="muted">(opcional)</small>
          <input value={r.nome} placeholder="ex.: Stop loss R$ 30" onChange={(e) => set("nome", e.target.value)} />
        </label>
        <label className="rg-check">
          <input type="checkbox" checked={r.respeitar_pix} onChange={(e) => set("respeitar_pix", e.target.checked)} />
          Não pausar se tiver PIX gerado nos últimos 30 min (pode virar venda)
        </label>
      </div>

      <div className="rg-acoes">
        <button type="button" className="chip" disabled={!valido || carregando} onClick={() => rodar("simular")}>
          Simular agora
        </button>
        <button type="button" className="primario" disabled={!valido || carregando} onClick={() => rodar("salvar")}>
          {carregando ? "Salvando…" : inicial ? "Salvar alterações" : "Criar regra"}
        </button>
        {aoFechar && <button type="button" className="chip" onClick={aoFechar}>Cancelar</button>}
      </div>
      {!valido && <span className="ctrl-erro grande">Gasto mínimo de R$ 1,00.</span>}
      {erro && <span className="ctrl-erro grande">{erro}</span>}

      {sim && (
        <div className="rg-sim">
          {sim.length === 0 ? (
            <p className="muted">Agora, nenhum {rotulo} bate nessa regra (com o gasto lido da Meta nos últimos minutos).</p>
          ) : (
            <>
              <p>Se a regra estivesse ligada agora, ela {r.acao === "pausar" ? "pausaria" : "avisaria sobre"}:</p>
              <ul>
                {sim.map((i) => (
                  <li key={i.id}>
                    <b>{i.nome}</b> — {brl(i.gasto)} gastos, {i.vendas} venda(s)
                    {i.motivo_pular && <span className="tag wait">pulado: {i.motivo_pular}</span>}
                  </li>
                ))}
              </ul>
              <p className="muted">Itens já pausados na Meta são ignorados na hora de executar.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Linha de uma regra existente: liga/desliga, editar, excluir. */
export function LinhaRegra({
  regra, descricao, onde, ultimo, campanhas,
}: { regra: RegraUI; descricao: string; onde: string; ultimo: string | null; campanhas: { id: string; nome: string }[] }) {
  const router = useRouter();
  const [on, setOn] = useState(!!regra.ativo);
  const [editando, setEditando] = useState(false);
  const [excluir, setExcluir] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");

  const fazer = async (body: object, depois: () => void) => {
    setCarregando(true);
    setErro("");
    try { await api(body); depois(); router.refresh(); } catch (e: any) { setErro(e.message); } finally { setCarregando(false); }
  };

  return (
    <div className={`rg-item${on ? "" : " desligada"}`}>
      <div className="rg-topo">
        <button type="button" role="switch" aria-checked={on} aria-label={on ? "Desligar regra" : "Ligar regra"}
          className={`chave${on ? " on" : ""}${carregando ? " carregando" : ""}`} disabled={carregando}
          onClick={() => fazer({ op: "ligar", id: regra.id, ativo: !on }, () => setOn(!on))}>
          <i />
        </button>
        <div className="rg-texto">
          {regra.nome && <b>{regra.nome}</b>}
          <span>{descricao}</span>
          <small className="muted">{onde}{ultimo ? ` · Última verificação: ${ultimo}` : on ? " · Aguardando a primeira verificação" : ""}</small>
        </div>
        <div className="rg-botoes">
          <button type="button" className="chip" onClick={() => setEditando(!editando)}>Editar</button>
          {excluir ? (
            <span className="confirma">
              Excluir?
              <button type="button" className="sim" onClick={() => fazer({ op: "excluir", id: regra.id }, () => {})}>Sim</button>
              <button type="button" onClick={() => setExcluir(false)}>Não</button>
            </span>
          ) : (
            <button type="button" className="chip" onClick={() => setExcluir(true)}>Excluir</button>
          )}
        </div>
      </div>
      {erro && <span className="ctrl-erro grande">{erro}</span>}
      {editando && <EditorRegra inicial={regra} campanhas={campanhas} aoFechar={() => setEditando(false)} />}
    </div>
  );
}

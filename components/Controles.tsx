"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

async function enviar(body: object) {
  const r = await fetch("/api/meta/acao", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ ok: false, erro: "erro de rede" }));
  if (!j.ok) throw new Error(j.erro || "falhou");
}

/** Liga/desliga campanha, conjunto ou anúncio. */
export function ChaveStatus({ id, ativo, nome }: { id: string; ativo: boolean; nome: string }) {
  const router = useRouter();
  const [on, setOn] = useState(ativo);
  // quando o painel relê a Meta (Atualizar / trocar período), a chave segue o status novo
  useEffect(() => setOn(ativo), [ativo]);
  const [carregando, setCarregando] = useState(false);
  const [confirmar, setConfirmar] = useState(false);
  const [erro, setErro] = useState("");

  const aplicar = async () => {
    setConfirmar(false);
    setCarregando(true);
    setErro("");
    try {
      await enviar({ id, acao: "status", valor: on ? "PAUSED" : "ACTIVE" });
      setOn(!on);
      router.refresh();
    } catch (e: any) {
      setErro(e.message);
    } finally {
      setCarregando(false);
    }
  };

  return (
    <span className="ctrl">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`${on ? "Pausar" : "Ativar"} ${nome}`}
        className={`chave${on ? " on" : ""}${carregando ? " carregando" : ""}`}
        disabled={carregando}
        onClick={() => setConfirmar(true)}
      >
        <i />
      </button>
      {confirmar && (
        <span className="confirma">
          {on ? "Pausar?" : "Ativar?"}
          <button type="button" className="sim" onClick={aplicar}>Sim</button>
          <button type="button" onClick={() => setConfirmar(false)}>Não</button>
        </span>
      )}
      {erro && <span className="ctrl-erro" title={erro}>{erro}</span>}
    </span>
  );
}

/** Mostra e edita o orçamento (diário ou total). */
export function EditaOrcamento({ id, valor, tipo }: { id: string; valor: number; tipo: string | null }) {
  const router = useRouter();
  const [editando, setEditando] = useState(false);
  const [atual, setAtual] = useState(valor);
  const [texto, setTexto] = useState((valor / 100).toFixed(2).replace(".", ","));
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  // atalhos em % ou em R$; a última escolha fica lembrada neste navegador
  const [modo, setModo] = useState<"pct" | "valor">(() => {
    try { return localStorage.getItem("orc-modo") === "valor" ? "valor" : "pct"; } catch { return "pct"; }
  });
  const trocarModo = (m: "pct" | "valor") => {
    setModo(m);
    try { localStorage.setItem("orc-modo", m); } catch { /* sem armazenamento */ }
  };

  const novo = Math.round(Number(texto.replace(/\./g, "").replace(",", ".")) * 100);
  const valido = Number.isFinite(novo) && novo >= 100;
  const delta = valido && atual ? ((novo - atual) / atual) * 100 : 0;

  const salvar = async () => {
    if (!valido) return;
    setCarregando(true);
    setErro("");
    try {
      await enviar({ id, acao: "orcamento", valor: novo });
      setAtual(novo);
      setEditando(false);
      router.refresh();
    } catch (e: any) {
      setErro(e.message);
    } finally {
      setCarregando(false);
    }
  };
  const ajusta = (pct: number) => setTexto(((atual * (1 + pct / 100)) / 100).toFixed(2).replace(".", ","));
  const soma = (reais: number) => setTexto(((atual + reais * 100) / 100).toFixed(2).replace(".", ","));

  if (!editando) {
    return (
      <button type="button" className="orc" onClick={() => setEditando(true)} title="Editar orçamento">
        {brl(atual)}
        <small>{tipo === "total" ? "total" : "/dia"} ✎</small>
      </button>
    );
  }
  return (
    <span className="orc-edit">
      <span className="orc-linha">
        R$
        <input
          inputMode="decimal"
          value={texto}
          autoFocus
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") salvar();
            if (e.key === "Escape") setEditando(false);
          }}
        />
      </span>
      <span className="orc-modo" role="group" aria-label="Aumentar por">
        <button type="button" className={modo === "pct" ? "on" : ""} onClick={() => trocarModo("pct")}>Porcentagem</button>
        <button type="button" className={modo === "valor" ? "on" : ""} onClick={() => trocarModo("valor")}>Valor</button>
      </span>
      <span className="orc-rapido">
        {modo === "pct"
          ? [20, 30, 50, 100].map((p) => <button type="button" key={p} onClick={() => ajusta(p)}>+{p}%</button>)
          : [10, 15, 20, 30].map((v) => <button type="button" key={v} onClick={() => soma(v)}>+R$ {v}</button>)}
      </span>
      {valido && novo !== atual && (
        <small className={delta > 0 ? "verde" : "vermelho"}>
          {brl(atual)} → {brl(novo)} ({delta > 0 ? "+" : ""}{delta.toFixed(0)}%)
        </small>
      )}
      <span className="orc-acoes">
        <button type="button" className="sim" disabled={!valido || carregando || novo === atual} onClick={salvar}>
          {carregando ? "Salvando…" : "Salvar"}
        </button>
        <button type="button" onClick={() => { setEditando(false); setErro(""); }}>Cancelar</button>
      </span>
      {erro && <span className="ctrl-erro">{erro}</span>}
    </span>
  );
}

/** Caixa "voltar o orçamento para R$ X às HH:MM todo dia" (regra automática). O valor é editável. */
export function RegraOrcamento({
  id, ativo, valor, hora, ultimo, atual,
}: { id: string; ativo: boolean; valor: number; hora: string; ultimo?: { dia: string; ok: boolean; msg: string } | null; atual: number }) {
  const router = useRouter();
  const [on, setOn] = useState(ativo);
  const [v, setV] = useState(valor);
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState((valor / 100).toFixed(2).replace(".", ","));
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");

  const novo = Math.round(Number(texto.replace(/\./g, "").replace(",", ".")) * 100);
  const valido = Number.isFinite(novo) && novo >= 100;

  const salvar = async (ativoNovo: boolean, valorNovo: number) => {
    setCarregando(true);
    setErro("");
    try {
      const r = await fetch("/api/regras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ativo: ativoNovo, valor: valorNovo, hora }),
      });
      const j = await r.json().catch(() => ({ ok: false, erro: "erro de rede" }));
      if (!j.ok) throw new Error(j.erro || "falhou");
      setOn(ativoNovo);
      setV(valorNovo);
      setEditando(false);
      router.refresh();
    } catch (e: any) {
      setErro(e.message);
    } finally {
      setCarregando(false);
    }
  };

  const titulo = ultimo
    ? `Última execução: ${ultimo.dia.split("-").reverse().join("/")} — ${ultimo.ok ? "ok" : "erro: " + (ultimo.msg || "execução interrompida")}`
    : "Todo dia, nesse horário, o orçamento diário vai para esse valor automaticamente";
  return (
    <span className="regra">
      <span className={`regra-caixa${on ? " on" : ""}${carregando ? " carregando" : ""}`} title={titulo}>
        <input type="checkbox" checked={on} disabled={carregando} onChange={() => salvar(!on, v)}
          aria-label={`Regra: orçamento às ${hora}`} />
        ⏰ {hora} →
        <button type="button" className="regra-valor" disabled={carregando}
          onClick={() => { setTexto((v / 100).toFixed(2).replace(".", ",")); setEditando(!editando); }}
          title="Escolher o orçamento que começa nesse horário">
          {brl(v)} ✎
        </button>
        {on && ultimo && !ultimo.ok && <b className="vermelho"> ⚠</b>}
      </span>
      {editando && (
        <span className="orc-edit regra-edit">
          <small>Orçamento às {hora} · hoje {brl(atual)}</small>
          <span className="orc-linha">
            R$
            <input
              inputMode="decimal"
              value={texto}
              autoFocus
              onChange={(e) => setTexto(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && valido) salvar(true, novo);
                if (e.key === "Escape") setEditando(false);
              }}
            />
          </span>
          <span className="orc-rapido">
            {[-30, -20, 20, 30].map((p) => (
              <button type="button" key={p} title={`${p > 0 ? "+" : ""}${p}% do orçamento atual (${brl(atual)})`}
                onClick={() => setTexto(((atual * (1 + p / 100)) / 100).toFixed(2).replace(".", ","))}>
                {p > 0 ? "+" : ""}{p}%
              </button>
            ))}
          </span>
          <span className="orc-acoes">
            <button type="button" className="sim" disabled={!valido || carregando} onClick={() => salvar(true, novo)}>
              {carregando ? "Salvando…" : on ? "Salvar" : "Salvar e ligar"}
            </button>
            <button type="button" onClick={() => { setEditando(false); setErro(""); }}>Cancelar</button>
          </span>
        </span>
      )}
      {on && ultimo && !ultimo.ok && (
        <span className="ctrl-erro">
          Erro em {ultimo.dia.split("-").reverse().slice(0, 2).join("/")}: {ultimo.msg || "a execução foi interrompida antes de terminar"}
          <button type="button" className="regra-limpar" title="Apagar este aviso" disabled={carregando}
            onClick={async () => {
              setCarregando(true);
              await fetch("/api/regras", {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, limparErro: true }),
              }).catch(() => {});
              setCarregando(false);
              router.refresh();
            }}>✕</button>
        </span>
      )}
      {erro && <span className="ctrl-erro">{erro}</span>}
    </span>
  );
}

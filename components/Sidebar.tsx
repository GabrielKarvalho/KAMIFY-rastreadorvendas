"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Logo from "@/components/Logo";
import { usePathname, useSearchParams } from "next/navigation";
import TemaToggle from "@/components/TemaToggle";

const ICONES: Record<string, React.ReactNode> = {
  painel: <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  campanhas: <path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zm13-3a5 5 0 0 1 0 8m2.5-10.5a8.5 8.5 0 0 1 0 13" />,
  vendas: <><circle cx="12" cy="12" r="9" /><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.7 0-3 .9-3 2.2 0 3 6 1.6 6 4.6 0 1.3-1.3 2.2-3 2.2-1.3 0-2.4-.5-3-1.4M12 6v2m0 8v2" /></>,
  utm: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  regras: <path d="M13 3 4 14h7l-1 7 9-11h-7z" />,
  importar: <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />,
};

const ITENS = [
  { href: "/painel", rotulo: "Painel", icone: "painel" },
  { href: "/painel/campanhas", rotulo: "Campanhas", icone: "campanhas" },
  { href: "/painel/vendas", rotulo: "Vendas", icone: "vendas" },
  { href: "/painel/regras", rotulo: "Regras", icone: "regras" },
  { href: "/painel/importar", rotulo: "Importar", icone: "importar" },
  { href: "/painel/utm", rotulo: "Parâmetros UTM", icone: "utm", curto: "UTM" },
];

export default function Sidebar() {
  const path = usePathname();
  const sp = useSearchParams();
  const manter = new URLSearchParams();
  for (const k of ["periodo", "de", "ate", "produto", "conta"]) {
    const v = sp.get(k);
    if (v) manter.set(k, v);
  }
  const qs = manter.toString();

  // menu recolhido no computador (a escolha fica salva neste navegador)
  const [recolhido, setRecolhido] = useState(false);
  useEffect(() => setRecolhido(document.documentElement.dataset.menu === "recolhido"), []);
  const alternarMenu = () => {
    const novo = !recolhido;
    if (novo) document.documentElement.dataset.menu = "recolhido";
    else delete document.documentElement.dataset.menu;
    setRecolhido(novo);
    try {
      localStorage.setItem("kamify-menu", novo ? "recolhido" : "aberto");
    } catch {}
  };
  const rotuloMenu = recolhido ? "Expandir menu" : "Recolher menu";

  const icone = (k: string) => (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {ICONES[k]}
    </svg>
  );
  return (
    <>
    <nav className="bottom-nav" aria-label="Navegação">
      {ITENS.map((it) => {
        const ativo = it.href === "/painel" ? path === "/painel" : path.startsWith(it.href);
        return (
          <Link key={it.href} href={qs ? `${it.href}?${qs}` : it.href} className={ativo ? "on" : ""}>
            {icone(it.icone)}
            <span>{(it as any).curto || it.rotulo}</span>
          </Link>
        );
      })}
    </nav>
    <aside className="side">
      <div className="logo">
        <Logo tamanho={30} />
        <span>KAMI<b>FY</b></span>
        <button type="button" className="menu-btn" onClick={alternarMenu} aria-label={rotuloMenu} aria-expanded={!recolhido} title={rotuloMenu}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d={recolhido ? "M9 4v16M13.5 9.5 16 12l-2.5 2.5" : "M9 4v16M16 9.5 13.5 12l2.5 2.5"} />
          </svg>
        </button>
      </div>
      <nav>
        {ITENS.map((it) => {
          const ativo = it.href === "/painel" ? path === "/painel" : path.startsWith(it.href);
          return (
            <Link key={it.href} href={qs ? `${it.href}?${qs}` : it.href} className={ativo ? "on" : ""} aria-label={it.rotulo} title={recolhido ? it.rotulo : undefined}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {ICONES[it.icone]}
              </svg>
              <span>{it.rotulo}</span>
            </Link>
          );
        })}
      </nav>
      <form action="/api/logout" method="post" className="sair">
        <TemaToggle comTexto />
        <button>Sair</button>
      </form>
    </aside>
    </>
  );
}

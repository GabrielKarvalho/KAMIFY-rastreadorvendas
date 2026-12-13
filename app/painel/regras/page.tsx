import Link from "next/link";
import { sql, garantirSchema } from "@/lib/db";
import TemaToggle from "@/components/TemaToggle";
import { EditorRegra, LinhaRegra, type RegraUI } from "@/components/RegrasGasto";
import { descrever, type RegraGasto } from "@/lib/regras-gasto";
import { brl } from "@/lib/filtros";

export const dynamic = "force-dynamic";

const quando = (d: string | Date) =>
  new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export default async function Regras() {
  await garantirSchema();
  const [regras, campanhas, disparos, orcamento] = await Promise.all([
    sql`SELECT * FROM regras_gasto ORDER BY id`,
    sql`SELECT id, nome FROM meta_objetos WHERE nivel = 'campanha' AND coalesce(status, '') NOT IN ('DELETED', 'ARCHIVED') ORDER BY nome`,
    sql`SELECT d.*, r.nome AS regra_nome FROM regras_gasto_disparos d LEFT JOIN regras_gasto r ON r.id = d.regra_id
        ORDER BY d.em DESC LIMIT 40`,
    sql`SELECT nome, valor, hora FROM regras_orcamento WHERE ativo ORDER BY hora`,
  ]) as any[][];

  const listaCamp = campanhas.map((c) => ({ id: String(c.id), nome: c.nome || String(c.id) }));
  const nomeCamp = new Map(listaCamp.map((c) => [c.id, c.nome]));

  return (
    <>
      <header className="topbar"><h1>Regras</h1><TemaToggle mobile /></header>

      <section className="box">
        <h2>Nova regra de gasto</h2>
        <p className="texto">
          A cada 5 minutos o Kamify lê o gasto da Meta, cruza com as vendas pagas de cada
          anúncio (pelo ID na UTM) e aplica as regras ligadas. Cada item é pausado no máximo uma vez por dia por regra:
          se você reativar na mão, a regra não pausa de novo no mesmo dia.
        </p>
        <EditorRegra campanhas={listaCamp} />
      </section>

      <section className="box">
        <h2>Suas regras</h2>
        {regras.length === 0 ? (
          <p className="muted">Nenhuma regra ainda. Crie a primeira acima — por exemplo: anúncio gastou R$ 30 hoje sem venda → pausar.</p>
        ) : (
          <div className="rg-lista">
            {regras.map((r: any) => {
              const ui: RegraUI = {
                id: Number(r.id), nome: r.nome || "", ativo: r.ativo, nivel: r.nivel, campanha_id: r.campanha_id || "",
                nome_contem: r.nome_contem || "", gasto_min: Number(r.gasto_min), vendas_max: Number(r.vendas_max),
                periodo: r.periodo, respeitar_pix: r.respeitar_pix, acao: r.acao,
              };
              const onde = [
                r.campanha_id ? `Campanha: ${nomeCamp.get(r.campanha_id) || r.campanha_id}` : "Todas as campanhas",
                r.nome_contem ? `nome contém “${r.nome_contem}”` : null,
              ].filter(Boolean).join(" · ");
              const ultimo = r.ultimo_em ? `${quando(r.ultimo_em)} — ${r.ultimo_msg || "ok"}` : null;
              return (
                <LinhaRegra key={r.id} regra={ui} descricao={descrever(r as RegraGasto)} onde={onde} ultimo={ultimo} campanhas={listaCamp} />
              );
            })}
          </div>
        )}
      </section>

      <section className="box">
        <h2>Histórico</h2>
        {disparos.length === 0 ? (
          <p className="muted">Nada pausado ainda.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead><tr><th className="l">Quando</th><th className="l">Item</th><th>Gasto</th><th>Vendas</th><th className="l">Regra</th><th className="l">Resultado</th></tr></thead>
              <tbody>
                {disparos.map((d: any) => (
                  <tr key={`${d.regra_id}-${d.objeto_id}-${d.dia}`}>
                    <td className="nome">{quando(d.em)}</td>
                    <td className="nome">{d.nome}</td>
                    <td>{brl(d.gasto)}</td>
                    <td>{d.vendas}</td>
                    <td className="nome">{d.regra_nome || `#${d.regra_id}`}</td>
                    <td className="nome">
                      <span className={`tag ${d.ok === false ? "bad" : d.acao === "pausar" ? "muted" : "wait"}`}>
                        {d.ok === false ? "erro" : d.ok == null ? "em andamento" : d.acao === "pausar" ? "pausado" : "aviso"}
                      </span>{" "}
                      {d.ok === false && <small className="vermelho">{d.msg}</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {orcamento.length > 0 && (
        <section className="box">
          <h2>Regras de orçamento por horário</h2>
          <p className="texto">Essas são configuradas direto na aba <Link href="/painel/campanhas">Campanhas</Link>, no orçamento de cada item.</p>
          <ul className="dicas">
            {orcamento.map((o: any, i: number) => <li key={i}>⏰ {o.hora} → <b>{o.nome}</b> volta para {brl(o.valor)}/dia</li>)}
          </ul>
        </section>
      )}
    </>
  );
}

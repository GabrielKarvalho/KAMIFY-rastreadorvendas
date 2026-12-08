import { NextRequest, NextResponse } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { estaLogado } from "@/lib/auth";
import { graphGet, graphPost } from "@/lib/meta-ads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_COPIAS = 5;

/**
 * Duplica um anúncio na Meta (POST /{ad_id}/copies).
 * body: { id, copias: 1–5, adsetId?: destino (vazio = mesmo conjunto), status: "PAUSED" | "ACTIVE", sufixo?: " - Cópia" }
 */
export async function POST(req: NextRequest) {
  if (!(await estaLogado())) return NextResponse.json({ ok: false, erro: "não autorizado" }, { status: 401 });
  await garantirSchema();

  const b = await req.json().catch(() => ({}));
  const id = String(b.id || "");
  const copias = Math.min(MAX_COPIAS, Math.max(1, Math.round(Number(b.copias) || 1)));
  const status = b.status === "ACTIVE" ? "ACTIVE" : "PAUSED";
  const sufixo = String(b.sufixo ?? " - Cópia").slice(0, 60);
  const adsetId = b.adsetId ? String(b.adsetId) : "";
  if (!/^\d+$/.test(id)) return NextResponse.json({ ok: false, erro: "id inválido" }, { status: 400 });
  if (adsetId && !/^\d+$/.test(adsetId)) return NextResponse.json({ ok: false, erro: "conjunto inválido" }, { status: 400 });

  const [obj] = (await sql`SELECT id, nivel, nome, conta, pai_id FROM meta_objetos WHERE id = ${id}`) as any[];
  if (!obj || obj.nivel !== "anuncio") {
    return NextResponse.json({ ok: false, erro: "anúncio não encontrado — clique em Atualizar" }, { status: 404 });
  }
  if (adsetId && adsetId !== obj.pai_id) {
    const [cj] = (await sql`SELECT conta FROM meta_objetos WHERE id = ${adsetId} AND nivel = 'conjunto'`) as any[];
    if (!cj) return NextResponse.json({ ok: false, erro: "conjunto de destino não encontrado" }, { status: 404 });
    if (cj.conta !== obj.conta) return NextResponse.json({ ok: false, erro: "o destino precisa ser da mesma conta de anúncios" }, { status: 400 });
  }
  const destino = adsetId || obj.pai_id;

  // Plano B: o /copies falha quando o criativo usa a conta de Instagram "sombra" da Página
  // (anúncio rodando só com a Página). Aí criamos o anúncio na mão, reaproveitando o criativo
  // e, se ainda assim falhar, um criativo novo apontando para o mesmo post (mantém curtidas/comentários).
  let original: any = null;
  const pegarOriginal = async () =>
    (original ??= await graphGet(id, { fields: "name,adset_id,tracking_specs,creative{id,effective_object_story_id,url_tags}" }));
  const erroInstagram = (msg: string) => /instagram/i.test(msg);
  const criarNaMao = async (nome: string): Promise<{ id: string; via: string }> => {
    const o = await pegarOriginal();
    const base: Record<string, string> = { name: nome, adset_id: destino, status };
    if (o.tracking_specs) base.tracking_specs = JSON.stringify(o.tracking_specs);
    try {
      const r = await graphPost(`${obj.conta}/ads`, { ...base, creative: JSON.stringify({ creative_id: o.creative.id }) });
      return { id: String(r.id), via: "mesmo criativo" };
    } catch (e: any) {
      const story = o.creative?.effective_object_story_id;
      if (!story || !erroInstagram(String(e?.message || e))) throw e;
      const cr = await graphPost(`${obj.conta}/adcreatives`, {
        name: `${nome} (criativo)`,
        object_story_id: story,
        ...(o.creative.url_tags ? { url_tags: o.creative.url_tags } : {}),
      });
      const r = await graphPost(`${obj.conta}/ads`, { ...base, creative: JSON.stringify({ creative_id: String(cr.id) }) });
      return { id: String(r.id), via: "mesmo post" };
    }
  };

  const criados: { id: string; nome: string }[] = [];
  const erros: string[] = [];
  for (let i = 0; i < copias; i++) {
    const suf = copias > 1 ? `${sufixo} ${i + 1}` : sufixo;
    try {
      let novoId = "";
      try {
        const r = await graphPost(`${id}/copies`, {
          status_option: status,
          rename_options: JSON.stringify(suf.trim() ? { rename_strategy: "ONLY_TOP_LEVEL_RENAME", rename_suffix: suf } : { rename_strategy: "NO_RENAME" }),
          ...(adsetId && adsetId !== obj.pai_id ? { adset_id: adsetId } : {}),
        });
        novoId = String(r.copied_ad_id || r.id || "");
      } catch (e: any) {
        if (!erroInstagram(String(e?.message || e))) throw e;
        const o = await pegarOriginal();
        novoId = (await criarNaMao(`${o.name || obj.nome}${suf}`)).id;
      }
      if (!novoId) throw new Error("a Meta não devolveu o ID da cópia");
      const novo = await graphGet(novoId, { fields: "id,name,status,effective_status,adset_id" }).catch(() => null);
      const nome = novo?.name || `${obj.nome}${suf}`;
      await sql`
        INSERT INTO meta_objetos (id, nivel, conta, pai_id, nome, status, status_config)
        VALUES (${novoId}, 'anuncio', ${obj.conta}, ${novo?.adset_id || destino}, ${nome}, ${novo?.effective_status || (status === "ACTIVE" ? "IN_PROCESS" : "PAUSED")}, ${novo?.status || status})
        ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, status = EXCLUDED.status, status_config = EXCLUDED.status_config, pai_id = EXCLUDED.pai_id, atualizado_em = now()`;
      await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                VALUES (${id}, 'anuncio', ${obj.nome}, 'duplicar', ${id}, ${novoId}, true, ${JSON.stringify({ destino, status, nome }).slice(0, 500)})`;
      criados.push({ id: novoId, nome });
    } catch (e: any) {
      const msg = String(e?.message || e);
      await sql`INSERT INTO meta_acoes (objeto_id, nivel, nome, acao, de, para, ok, resposta)
                VALUES (${id}, 'anuncio', ${obj.nome}, 'duplicar', ${id}, ${destino}, false, ${msg.slice(0, 500)})`;
      // sempre mostra o texto real da Meta; a dica vem junto
      const dica = erroInstagram(msg)
        ? "Dica: a Meta recusou por causa da conta de Instagram ligada à Página. No Gerenciador, em Identidade, escolha \"Usar Página do Facebook\" ou conecte um Instagram à conta de anúncios."
        : /page|página/i.test(msg) && /permiss/i.test(msg)
        ? "Dica: o usuário do sistema do token precisa ter a Página como ativo, com permissão de criar anúncios (Configurações do negócio → Usuários do sistema → Atribuir ativos → Páginas)."
        : /ads_management/i.test(msg)
        ? "Dica: o token precisa da permissão ads_management."
        : "";
      erros.push(`Meta: ${msg}${dica ? ` — ${dica}` : ""}`);
      break; // se uma cópia falhou, as próximas falhariam pelo mesmo motivo
    }
  }

  // força nova leitura da Meta na próxima abertura
  if (criados.length) await sql`DELETE FROM meta_sync WHERE chave LIKE '%:objetos'`;
  return NextResponse.json({ ok: criados.length > 0, criados, erro: erros[0] || null }, { status: criados.length ? 200 : 400 });
}

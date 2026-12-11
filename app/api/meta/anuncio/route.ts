import { NextRequest, NextResponse } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { estaLogado } from "@/lib/auth";
import { adsConfigurado, graphGet } from "@/lib/meta-ads";
import { impostoMetaPct, impostoPct } from "@/lib/consultas";
import { inicioDia, somaDia, diaSP } from "@/lib/filtros";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CTA: Record<string, string> = {
  SHOP_NOW: "Comprar agora", BUY_NOW: "Comprar", LEARN_MORE: "Saiba mais", SIGN_UP: "Cadastre-se",
  ORDER_NOW: "Peça agora", GET_OFFER: "Obter oferta", SUBSCRIBE: "Assinar", CONTACT_US: "Fale conosco",
  APPLY_NOW: "Inscreva-se já", DOWNLOAD: "Baixar", BOOK_NOW: "Reservar", WATCH_MORE: "Assistir mais",
  SEND_MESSAGE: "Enviar mensagem", MESSAGE_PAGE: "Enviar mensagem", WHATSAPP_MESSAGE: "Enviar mensagem (WhatsApp)",
  GET_QUOTE: "Pedir orçamento", NO_BUTTON: "Sem botão", SEE_MORE: "Ver mais", GET_STARTED: "Começar",
};

const unicos = (xs: unknown[]) => [...new Set(xs.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))];

/**
 * Detalhes de um anúncio: criativo (imagem, textos, link, UTMs), onde está, problemas,
 * métricas do período por dia e a lista de conjuntos (destinos para duplicar).
 * GET ?id=123&de=YYYY-MM-DD&ate=YYYY-MM-DD
 */
export async function GET(req: NextRequest) {
  if (!(await estaLogado())) return NextResponse.json({ ok: false, erro: "não autorizado" }, { status: 401 });
  await garantirSchema();
  const u = req.nextUrl.searchParams;
  const id = String(u.get("id") || "");
  if (!/^\d+$/.test(id)) return NextResponse.json({ ok: false, erro: "id inválido" }, { status: 400 });
  const dia = (s: string | null, padrao: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : padrao);
  const de = dia(u.get("de"), diaSP());
  const ate = dia(u.get("ate"), diaSP());

  const [obj] = (await sql`
    SELECT ad.id, ad.nome, ad.status, ad.status_config, ad.conta, ad.pai_id AS adset_id,
           cj.nome AS adset_nome, cj.pai_id AS campaign_id, cp.nome AS campaign_nome
    FROM meta_objetos ad
    LEFT JOIN meta_objetos cj ON cj.id = ad.pai_id
    LEFT JOIN meta_objetos cp ON cp.id = cj.pai_id
    WHERE ad.id = ${id}`) as any[];

  // ---- dados do banco: por dia no período ----
  const [diasAds, diasVendas, irmaos, conjuntos] = await Promise.all([
    sql`SELECT data::text AS dia, sum(gasto) AS gasto, sum(impressoes) AS impressoes, sum(cliques_link) AS cliques,
               sum(lp_views) AS visitas, sum(checkouts) AS ic
        FROM ads_diario WHERE ad_id = ${id} AND data BETWEEN ${de} AND ${ate} GROUP BY 1`,
    sql`SELECT to_char(criado_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS dia,
               count(*) FILTER (WHERE status='paid') AS vendas,
               coalesce(sum(valor) FILTER (WHERE status='paid'),0) AS bruto,
               coalesce(sum(valor - taxa) FILTER (WHERE status='paid'),0) AS fat,
               count(*) FILTER (WHERE metodo='pix') AS pix_gerados
        FROM vendas
        WHERE utm_content ~ ('\\|' || ${id} || '$') AND criado_em >= ${inicioDia(de)} AND criado_em < ${inicioDia(somaDia(ate, 1))}
        GROUP BY 1`,
    obj?.adset_id
      ? sql`SELECT count(*) AS total, count(*) FILTER (WHERE status = 'ACTIVE') AS ativos
            FROM meta_objetos WHERE nivel = 'anuncio' AND pai_id = ${obj.adset_id} AND coalesce(status,'') NOT IN ('DELETED','ARCHIVED')`
      : Promise.resolve([]),
    obj
      ? sql`SELECT cj.id, cj.nome, cj.status, cj.status_config, cp.nome AS campanha
            FROM meta_objetos cj LEFT JOIN meta_objetos cp ON cp.id = cj.pai_id
            WHERE cj.nivel = 'conjunto' AND cj.conta = ${obj.conta} AND coalesce(cj.status,'') NOT IN ('DELETED','ARCHIVED')
            ORDER BY (cj.status = 'ACTIVE') DESC, cp.nome, cj.nome`
      : Promise.resolve([]),
  ]);

  const mapaDias = new Map<string, any>();
  const linhaDia = (d: string) =>
    mapaDias.get(d) || mapaDias.set(d, { dia: d, gasto: 0, impressoes: 0, cliques: 0, visitas: 0, ic: 0, vendas: 0, bruto: 0, fat: 0, pix_gerados: 0 }).get(d);
  for (const r of diasAds as any[]) Object.assign(linhaDia(r.dia), { gasto: +r.gasto, impressoes: +r.impressoes, cliques: +r.cliques, visitas: +r.visitas, ic: +r.ic });
  for (const r of diasVendas as any[]) Object.assign(linhaDia(r.dia), { vendas: +r.vendas, bruto: +r.bruto, fat: +r.fat, pix_gerados: +r.pix_gerados });
  const dias = [...mapaDias.values()].sort((a, b) => (a.dia < b.dia ? 1 : -1));
  const tot = dias.reduce((s, d) => {
    for (const k of Object.keys(s)) s[k] += d[k];
    return s;
  }, { gasto: 0, impressoes: 0, cliques: 0, visitas: 0, ic: 0, vendas: 0, bruto: 0, fat: 0, pix_gerados: 0 } as Record<string, number>);
  const lucro = tot.fat - tot.gasto - Math.round(tot.gasto * impostoMetaPct()) - Math.round(tot.bruto * impostoPct());

  // ---- dados da Meta: criativo, links e problemas ----
  let meta: any = null;
  let erroMeta: string | null = null;
  if (adsConfigurado()) {
    try {
      let ad: any;
      try {
        ad = await graphGet(id, {
          fields: "id,name,status,effective_status,created_time,updated_time,preview_shareable_link,account_id,adset{id,name},campaign{id,name,objective},creative{id},issues_info,ad_review_feedback",
        });
      } catch {
        // alguns campos (prévia/revisão) podem não estar disponíveis: tenta o básico
        ad = await graphGet(id, { fields: "id,name,status,effective_status,created_time,updated_time,account_id,adset{id,name},campaign{id,name},creative{id}" });
      }
      let cr: any = {};
      if (ad.creative?.id) {
        cr = await graphGet(ad.creative.id, {
          fields: "id,name,title,body,thumbnail_url,image_url,video_id,object_type,call_to_action_type,url_tags,link_url,object_story_spec,asset_feed_spec,effective_object_story_id,instagram_permalink_url",
          thumbnail_width: "720",
          thumbnail_height: "720",
        }).catch((e) => ({ erro: String(e?.message || e) }));
      }
      const oss = cr.object_story_spec || {};
      const ld = oss.link_data || {};
      const vd = oss.video_data || {};
      const af = cr.asset_feed_spec || {};
      const ctaTipo = cr.call_to_action_type || ld.call_to_action?.type || vd.call_to_action?.type || af.call_to_action_types?.[0] || null;
      const video = !!(cr.video_id || vd.video_id || af.videos?.length);
      const carrossel = Array.isArray(ld.child_attachments) && ld.child_attachments.length > 0;
      const story = String(cr.effective_object_story_id || "");
      const [pagina, post] = story.includes("_") ? story.split("_") : [null, null];
      const conta = String(ad.account_id || obj?.conta || "").replace(/^act_/, "");

      const problemas: string[] = [];
      for (const i of ad.issues_info || []) problemas.push(i.error_summary ? `${i.error_summary}: ${i.error_message || ""}` : i.error_message);
      const fb = ad.ad_review_feedback || {};
      for (const grupo of Object.values(fb) as any[]) for (const [k, v] of Object.entries(grupo || {})) problemas.push(`${k}: ${v}`);

      meta = {
        nome: ad.name,
        status: ad.effective_status,
        statusConfig: ad.status,
        criado: ad.created_time || null,
        atualizado: ad.updated_time || null,
        campanha: ad.campaign ? { id: ad.campaign.id, nome: ad.campaign.name, objetivo: ad.campaign.objective || null } : null,
        conjunto: ad.adset ? { id: ad.adset.id, nome: ad.adset.name } : null,
        previa: ad.preview_shareable_link || null,
        gerenciador: conta ? `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${conta}&selected_ad_ids=${id}` : null,
        facebook: pagina && post ? `https://www.facebook.com/${pagina}/posts/${post}` : null,
        instagram: cr.instagram_permalink_url || null,
        imagem: cr.image_url || ld.picture || vd.image_url || cr.thumbnail_url || null,
        formato: carrossel ? `Carrossel (${ld.child_attachments.length} cards)` : video ? "Vídeo" : af.images?.length > 1 ? `Dinâmico (${af.images.length} imagens)` : "Imagem",
        cta: ctaTipo ? CTA[ctaTipo] || ctaTipo : null,
        titulos: unicos([cr.title, ld.name, vd.title, ...(af.titles || []).map((t: any) => t.text)]),
        textos: unicos([cr.body, ld.message, vd.message, ...(af.bodies || []).map((b: any) => b.text)]),
        links: unicos([cr.link_url, ld.link, ld.call_to_action?.value?.link, vd.call_to_action?.value?.link, ...(af.link_urls || []).map((l: any) => l.website_url)]),
        urlTags: cr.url_tags || null,
        problemas: unicos(problemas),
        erroCriativo: cr.erro || null,
      };
    } catch (e: any) {
      erroMeta = String(e?.message || e);
    }
  }

  return NextResponse.json({
    ok: true,
    id,
    nome: meta?.nome || obj?.nome || id,
    status: meta?.status || obj?.status || null,
    statusConfig: meta?.statusConfig || obj?.status_config || null,
    campanha: meta?.campanha || (obj?.campaign_id ? { id: obj.campaign_id, nome: obj.campaign_nome } : null),
    conjunto: meta?.conjunto || (obj?.adset_id ? { id: obj.adset_id, nome: obj.adset_nome } : null),
    irmaos: (irmaos as any[])[0] ? { total: +(irmaos as any[])[0].total, ativos: +(irmaos as any[])[0].ativos } : null,
    meta,
    erroMeta,
    periodo: { de, ate, tot, lucro, dias },
    conjuntos: (conjuntos as any[]).map((c) => ({ id: c.id, nome: c.nome, campanha: c.campanha, ativo: c.status === "ACTIVE" })),
  });
}

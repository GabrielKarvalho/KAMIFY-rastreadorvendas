import { sql } from "@/lib/db";
import type { VendaEntrada } from "@/lib/vendas";

/*
 * Origem de vendas que passaram pelo WhatsApp.
 * Caminho comum: anúncio → checkout (com UTMs) → sai para o WhatsApp → recebe um link sem UTMs → compra.
 * A venda chega sem UTM; aqui ela herda as UTMs (e fbc/fbp) da visita anterior da MESMA pessoa
 * (e-mail, telefone ou CPF) nos 7 dias anteriores. Assim conta para o anúncio certo no painel e na CAPI.
 *
 * Fontes de visita: tabela `visitas` (todo aviso das gateways: checkout aberto, dados preenchidos, abandono, PIX)
 * e as próprias vendas/PIX anteriores com UTM.
 */

type Visita = {
  sessao: string; email: string | null; tel8: string | null; doc: string | null;
  utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_content: string | null; utm_term: string | null;
  fbc: string | null; fbp: string | null; ip: string | null; useragent: string | null;
};

const CAMPOS_UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const comId = (v?: string | null) => !!v && /\|\d+$/.test(v);
/** Venda já sabe de qual anúncio veio? */
export const temAnuncio = (v: { utmCampaign?: string | null; utmContent?: string | null }) => comId(v.utmCampaign) || comId(v.utmContent);

const s = (v: unknown) => (v === null || v === undefined || v === "" || typeof v === "object" ? null : String(v).trim() || null);
const soDig = (v: unknown) => (s(v) || "").replace(/\D/g, "");
export const tel8De = (v: unknown) => { const d = soDig(v); return d.length >= 8 ? d.slice(-8) : null; };
export const docDe = (v: unknown) => { const d = soDig(v); return d.length >= 11 ? d : null; };
export const emailDe = (v: unknown) => { const e = (s(v) || "").toLowerCase(); return e.includes("@") ? e : null; };

/** UTMs, fbc/fbp, ip e navegador de qualquer lugar do aviso: campos utm_*, listas {key,value} e URLs com ?utm_. */
function varrer(o: any, out: Record<string, string>, prof = 0) {
  if (!o || prof > 6) return;
  if (typeof o === "string") {
    if (/^https?:\/\//.test(o) && /[?&](utm_|fbclid)/.test(o)) {
      try { new URL(o).searchParams.forEach((v, k) => { if (v) out[k.toLowerCase()] ??= v; }); } catch { /* URL inválida */ }
    }
    return;
  }
  if (Array.isArray(o)) { for (const i of o) varrer(i, out, prof + 1); return; }
  if (typeof o !== "object") return;
  const par = o.key ?? o.name ?? o.param;
  if (typeof par === "string" && s(o.value)) out[par.toLowerCase()] ??= s(o.value)!;
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === "object") varrer(v, out, prof + 1);
    else if (s(v)) {
      const kk = k.toLowerCase();
      out[kk.replace(/^utm(?=[a-z])/, "utm_")] ??= s(v)!; // utmCampaign → utm_campaign
      if (typeof v === "string" && /^https?:\/\//.test(v)) varrer(v, out, prof + 1);
    }
  }
}

/** Lê uma visita de um aviso de qualquer gateway. null = sem nada útil. */
export function extrairVisita(p: any, sessaoReserva: string): Visita | null {
  if (!p || typeof p !== "object") return null;
  const t: Record<string, string> = {};
  varrer(p, t);
  // dados da pessoa só dos blocos de cliente (não pegar e-mail do produtor/afiliado)
  const blocos = [p.client, p.customer, p.buyer, p.data?.client, p.data?.customer, p.session?.client, p.transaction?.client].filter((b) => b && typeof b === "object");
  const pega = (...ks: string[]) => { for (const b of blocos) for (const k of ks) if (s(b[k])) return b[k]; return null; };
  const fbclid = t.fbclid;
  const v: Visita = {
    sessao: s(p.sessionId ?? p.session_id ?? p.session?.id ?? p.checkoutSessionId ?? p.checkoutSession?.id ?? p.data?.sessionId) || sessaoReserva,
    email: emailDe(pega("email")),
    tel8: tel8De(pega("phone", "mobile_phone", "cellphone", "telefone", "phoneNumber")),
    doc: docDe(pega("cpf", "document", "cnpj", "doc")),
    utm_source: t.utm_source ?? null, utm_medium: t.utm_medium ?? null, utm_campaign: t.utm_campaign ?? null,
    utm_content: t.utm_content ?? null, utm_term: t.utm_term ?? null,
    fbc: t.fbc ?? t._fbc ?? (fbclid ? `fb.1.${Date.now()}.${fbclid}` : null),
    fbp: t.fbp ?? t._fbp ?? null,
    ip: t.ip ?? t.clientip ?? t.client_ip ?? null,
    useragent: t.useragent ?? t.user_agent ?? null,
  };
  for (const k of CAMPOS_UTM) if (v[k]) v[k] = v[k]!.slice(0, 500);
  const temContato = !!(v.email || v.tel8 || v.doc);
  const temUtm = !!(v.utm_campaign || v.utm_content);
  return temContato || temUtm ? v : null;
}

/** Guarda (ou completa) a visita. Avisos da mesma sessão de checkout são juntados numa linha só. */
export async function registrarVisita(gateway: string, evento: string | null, p: any, recebidoEm?: string) {
  const v = extrairVisita(p, `${gateway}:${crypto.randomUUID()}`);
  if (!v) return;
  await sql`
    INSERT INTO visitas (gateway, sessao, evento, recebido_em, email, tel8, doc,
      utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbc, fbp, ip, useragent)
    VALUES (${gateway}, ${v.sessao}, ${evento}, ${recebidoEm ?? new Date().toISOString()}, ${v.email}, ${v.tel8}, ${v.doc},
      ${v.utm_source}, ${v.utm_medium}, ${v.utm_campaign}, ${v.utm_content}, ${v.utm_term}, ${v.fbc}, ${v.fbp}, ${v.ip}, ${v.useragent})
    ON CONFLICT (gateway, sessao) DO UPDATE SET
      evento = coalesce(EXCLUDED.evento, visitas.evento),
      recebido_em = GREATEST(visitas.recebido_em, EXCLUDED.recebido_em),
      email = coalesce(visitas.email, EXCLUDED.email), tel8 = coalesce(visitas.tel8, EXCLUDED.tel8), doc = coalesce(visitas.doc, EXCLUDED.doc),
      utm_source = coalesce(visitas.utm_source, EXCLUDED.utm_source), utm_medium = coalesce(visitas.utm_medium, EXCLUDED.utm_medium),
      utm_campaign = coalesce(visitas.utm_campaign, EXCLUDED.utm_campaign), utm_content = coalesce(visitas.utm_content, EXCLUDED.utm_content),
      utm_term = coalesce(visitas.utm_term, EXCLUDED.utm_term), fbc = coalesce(visitas.fbc, EXCLUDED.fbc), fbp = coalesce(visitas.fbp, EXCLUDED.fbp),
      ip = coalesce(visitas.ip, EXCLUDED.ip), useragent = coalesce(visitas.useragent, EXCLUDED.useragent)`;
}

type Origem = Visita & { ref: string };

/** Visita mais recente da mesma pessoa, com anúncio identificado, até 7 dias antes (ou 1h depois) do pedido. */
export async function acharOrigem(c: { id: string; email?: string | null; telefone?: string | null; documento?: string | null; em: string }): Promise<Origem | null> {
  const email = emailDe(c.email), tel = tel8De(c.telefone), doc = docDe(c.documento);
  if (!email && !tel && !doc) return null;
  const [o] = (await sql.query(`
    SELECT * FROM (
      SELECT 'venda:' || v.id AS ref, v.criado_em AS em, lower(v.cliente_email) AS email,
             right(regexp_replace(coalesce(v.cliente_telefone, ''), '\\D', '', 'g'), 8) AS tel8,
             regexp_replace(coalesce(v.cliente_documento, ''), '\\D', '', 'g') AS doc,
             v.utm_source, v.utm_medium, v.utm_campaign, v.utm_content, v.utm_term, v.fbc, v.fbp, v.ip, v.useragent
      FROM vendas v WHERE v.id <> $1 AND (v.utm_campaign ~ '\\|[0-9]+$' OR v.utm_content ~ '\\|[0-9]+$')
      UNION ALL
      SELECT 'visita:' || x.id, x.recebido_em, x.email, x.tel8, x.doc,
             x.utm_source, x.utm_medium, x.utm_campaign, x.utm_content, x.utm_term, x.fbc, x.fbp, x.ip, x.useragent
      FROM visitas x WHERE (x.utm_campaign ~ '\\|[0-9]+$' OR x.utm_content ~ '\\|[0-9]+$')
    ) o
    WHERE o.em BETWEEN $5::timestamptz - interval '7 days' AND $5::timestamptz + interval '1 hour'
      AND (($2::text IS NOT NULL AND o.email = $2) OR ($3::text IS NOT NULL AND o.tel8 = $3) OR ($4::text IS NOT NULL AND o.doc = $4))
    ORDER BY (o.utm_content ~ '\\|[0-9]+$') DESC, o.em DESC LIMIT 1`,
    [c.id, email, tel, doc, c.em])) as any[];
  return o || null;
}

/** Venda sem anúncio identificado: completa com a origem da visita anterior da mesma pessoa (antes de gravar e da CAPI). */
export async function herdarOrigem(v: VendaEntrada): Promise<VendaEntrada> {
  if (temAnuncio(v)) return v;
  const o = await acharOrigem({ id: v.id, email: v.clienteEmail, telefone: v.clienteTelefone, documento: v.clienteDocumento, em: v.criadoEm })
    .catch((e) => { console.error("[origem]", e?.message); return null; });
  if (!o) return v;
  return {
    ...v,
    utmSource: o.utm_source, utmMedium: o.utm_medium, utmCampaign: o.utm_campaign, utmContent: o.utm_content, utmTerm: o.utm_term,
    fbc: v.fbc ?? o.fbc, fbp: v.fbp ?? o.fbp, ip: v.ip ?? o.ip, useragent: v.useragent ?? o.useragent,
    utmHerdadaDe: o.ref,
  };
}

/**
 * Uma vez (aos poucos, em segundo plano): guarda as visitas dos avisos dos últimos 30 dias que já estão no banco
 * e liga as vendas sem anúncio desse período. Não reenvia nada para a Meta.
 */
export async function recuperarOrigensAntigas() {
  const ler = async (k: string) => ((await sql`SELECT valor FROM config WHERE chave = ${k}`) as any[])[0]?.valor ?? null;
  const gravar = (k: string, v: string) =>
    sql`INSERT INTO config (chave, valor) VALUES (${k}, ${v}) ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`;
  if ((await ler("origem_bf_fim")) === "1") return;

  for (const [tabela, chave] of [["webhook_log", "origem_bf_log"], ["carrinhos", "origem_bf_car"]] as const) {
    let ultimo = Number((await ler(chave)) ?? 0);
    if (ultimo < 0) continue;
    const linhas = (await sql.query(
      `SELECT id, gateway, ${tabela === "webhook_log" ? "status" : "NULL"} AS evento, recebido_em, payload FROM ${tabela}
       WHERE id > $1 AND recebido_em > now() - interval '30 days' ORDER BY id LIMIT 400`, [ultimo])) as any[];
    for (const l of linhas) {
      await registrarVisita(l.gateway, l.evento, l.payload, new Date(l.recebido_em).toISOString()).catch(() => {});
      ultimo = Number(l.id);
    }
    await gravar(chave, linhas.length < 400 ? "-1" : String(ultimo));
    if (linhas.length === 400) return; // continua no próximo aviso
  }

  const semOrigem = (await sql`
    SELECT id, cliente_email, cliente_telefone, cliente_documento, criado_em FROM vendas
    WHERE criado_em > now() - interval '30 days' AND utm_herdada_de IS NULL
      AND NOT (coalesce(utm_campaign, '') ~ '\\|[0-9]+$' OR coalesce(utm_content, '') ~ '\\|[0-9]+$')
      AND (cliente_email IS NOT NULL OR cliente_telefone IS NOT NULL OR cliente_documento IS NOT NULL)
    ORDER BY criado_em DESC LIMIT 300`) as any[];
  for (const v of semOrigem) {
    const o = await acharOrigem({ id: v.id, email: v.cliente_email, telefone: v.cliente_telefone, documento: v.cliente_documento, em: new Date(v.criado_em).toISOString() });
    if (!o) continue;
    await sql`UPDATE vendas SET utm_source = ${o.utm_source}, utm_medium = ${o.utm_medium}, utm_campaign = ${o.utm_campaign},
                utm_content = ${o.utm_content}, utm_term = ${o.utm_term}, fbc = coalesce(fbc, ${o.fbc}), fbp = coalesce(fbp, ${o.fbp}),
                utm_herdada_de = ${o.ref}
              WHERE id = ${v.id} AND utm_herdada_de IS NULL`;
  }
  await gravar("origem_bf_fim", "1");
}

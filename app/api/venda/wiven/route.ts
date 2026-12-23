import { NextRequest, NextResponse, after } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { iguais } from "@/lib/auth";
import { registrarVenda, txt, type VendaEntrada } from "@/lib/vendas";
import { recuperarOrigensAntigas, registrarVisita } from "@/lib/origem";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/*
 * Webhook da Wiven → mesmo formato de venda da Wiapy (lib/vendas.ts).
 *
 * Formato real (conferido em avisos recebidos em 17/12/2026):
 *   raiz:        event, offerCode, checkoutUrl, orderId, orderUrl, client, transaction, subscription,
 *                orderItems, trackProps   (token vem no corpo, campo `token`)
 *   transaction: id, identifier, status, paymentMethod, originalAmount, amount, commissionAmount (só no pago),
 *                currency, installments, createdAt, payedAt, chargeAmount, pixInformation, boletoInformation
 *   client:      id, name, email, phone, cpf, cnpj, address
 *   eventos:     TRANSACTION_CREATED, TRANSACTION_PAID, TRANSACTION_REFUNDED, TRANSACTION_CHARGED_BACK,
 *                SESSION_ABANDONED, SESSION_CLIENT_UPDATED (ignorado)
 *
 * Taxa da Wiven = amount − commissionAmount (o que fica para você).
 * Se a Wiven não mandar commissionAmount, usa WIVEN_TAXA_PCT (%) e WIVEN_TAXA_FIXA (R$) das variáveis de ambiente.
 */

const STATUS: Record<string, string> = {
  TRANSACTION_CREATED: "unpaid",
  TRANSACTION_PENDING: "unpaid",
  TRANSACTION_WAITING_PAYMENT: "unpaid",
  TRANSACTION_PAID: "paid",
  TRANSACTION_APPROVED: "paid",
  TRANSACTION_REFUNDED: "refunded",
  TRANSACTION_CHARGED_BACK: "chargedback",
  TRANSACTION_CHARGEBACK: "chargedback",
  TRANSACTION_REFUSED: "credit_card_declined",
  TRANSACTION_DECLINED: "credit_card_declined",
  TRANSACTION_FAILED: "credit_card_declined",
};

const primeiro = (...vals: unknown[]) => {
  for (const v of vals) if (v !== null && v !== undefined && v !== "") return String(v);
  return null;
};

/** A Wiven manda os valores em REAIS: 29.9 = R$ 29,90 e 47 = R$ 47,00 (valor redondo vem sem casas decimais).
 *  Se um dia ela passar a mandar centavos, defina WIVEN_VALORES_EM_REAIS=false. */
const EM_REAIS = process.env.WIVEN_VALORES_EM_REAIS !== "false";
/** Versão do cálculo, gravada em raw._kamify_v. Aumente para recalcular os valores das vendas já gravadas. */
const VERSAO = 3;

/** Converte para centavos. */
function centavos(v: unknown): number {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return 0;
    return EM_REAIS || !Number.isInteger(v) ? Math.round(v * 100) : v;
  }
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return EM_REAIS ? Number(s) * 100 : Number(s);
  const n = Number(s.replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Primeiro campo de valor encontrado; campos "InCents" são sempre centavos. */
function valorDe(o: any, nomes: string[]): number {
  if (!o || typeof o !== "object") return 0;
  for (const n of nomes) {
    const cents = o[`${n}InCents`] ?? o[`${n}_in_cents`] ?? o[`${n}_cents`];
    if (cents !== undefined && cents !== null && cents !== "") return Math.round(Number(cents)) || 0;
  }
  for (const n of nomes) {
    if (o[n] !== undefined && o[n] !== null && o[n] !== "" && typeof o[n] !== "object") return centavos(o[n]);
  }
  return 0;
}

function metodo(v: unknown): string | null {
  const s = String(v ?? "").toLowerCase();
  if (!s) return null;
  if (s.includes("pix")) return "pix";
  if (s.includes("boleto") || s.includes("billet") || s.includes("slip")) return "billet";
  if (s.includes("card") || s.includes("cartao") || s.includes("cartão") || s.includes("credit")) return "credit_card";
  return s;
}

function dataIso(v: unknown): string | null {
  if (!v || typeof v === "object") return null;
  const d = new Date(typeof v === "number" && v < 1e12 ? v * 1000 : (v as any));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** trackProps pode vir como objeto ({utm_source: ...}) ou lista ([{key, value}] / [{name, value}]). */
function lerTrack(...fontes: any[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fontes) {
    if (!f) continue;
    if (Array.isArray(f)) {
      for (const i of f) {
        const k = i?.key ?? i?.name ?? i?.param;
        if (k && i?.value != null && i.value !== "") out[String(k)] ??= String(i.value);
      }
    } else if (typeof f === "object") {
      for (const [k, v] of Object.entries(f)) {
        if (v != null && v !== "" && typeof v !== "object") out[k] ??= String(v);
      }
    }
  }
  return out;
}

const ehBump = (i: any) =>
  !!(i?.isOrderBump || i?.orderBump || i?.is_order_bump || i?.bump ||
     /bump/i.test(String(i?.type ?? i?.kind ?? i?.origin ?? i?.itemType ?? "")));

/** Taxa: amount − commissionAmount; sem isso, a taxa configurada (WIVEN_TAXA_PCT + WIVEN_TAXA_FIXA). */
function calcularTaxa(t: any, valor: number): number {
  const explicita = valorDe(t, ["fee", "fees", "platformFee", "totalFee", "wivenFee"]);
  if (explicita > 0) return explicita;
  const liquido = valorDe(t, ["commissionAmount", "netAmount", "sellerAmount", "liquidAmount"]);
  if (liquido > 0 && liquido <= valor) return valor - liquido;
  const pct = Number(String(process.env.WIVEN_TAXA_PCT ?? "").replace(",", "."));
  const fixa = Number(String(process.env.WIVEN_TAXA_FIXA ?? "").replace(",", "."));
  if (valor > 0 && (pct > 0 || fixa > 0)) {
    return Math.round(valor * ((Number.isFinite(pct) ? pct : 0) / 100) + (Number.isFinite(fixa) ? fixa : 0) * 100);
  }
  return 0;
}

/** Converte um aviso da Wiven no formato único de venda. null = não é aviso de venda. */
function converterWiven(p: any): VendaEntrada | null {
  const evento = String(p?.event ?? p?.type ?? "").toUpperCase();
  const status = STATUS[evento];
  const t = p?.transaction ?? {};
  if (!status || !t.id) return null;
  const c = p?.client ?? t.client ?? {};

  // Itens: na Wiven ficam na RAIZ (orderItems)
  const itens: any[] = Array.isArray(p?.orderItems) ? p.orderItems : Array.isArray(t.orderItems) ? t.orderItems : [];
  const valorItem = (i: any) => {
    const unit =
      valorDe(i, ["total", "amount", "price", "value", "offerPrice"]) ||
      valorDe(i?.offer, ["price", "amount"]) ||
      valorDe(i?.product, ["price", "amount"]);
    const qtd = Number(i?.quantity ?? 1) || 1;
    return i?.total !== undefined ? unit : unit * qtd;
  };
  const algumMarcado = itens.some(ehBump);
  const principal = algumMarcado ? itens.find((i) => !ehBump(i)) : itens[0];
  const bumpsItens = algumMarcado ? itens.filter(ehBump) : itens.slice(1);
  const nomeItem = (i: any) => primeiro(i?.product?.name, i?.offer?.name, i?.name, i?.title);
  const orderbumps = bumpsItens.map((i) => ({
    id: primeiro(i?.product?.id, i?.productId, i?.offer?.code, i?.id) ?? undefined,
    title: nomeItem(i) ?? undefined,
    amount: valorItem(i),
  }));

  // Valores
  const somaItens = itens.reduce((s, i) => s + valorItem(i), 0);
  const valor = valorDe(t, ["amount", "chargeAmount", "originalAmount", "total", "value"]) || somaItens;
  const taxa = status === "paid" || valorDe(t, ["commissionAmount"]) ? calcularTaxa(t, valor) : 0;
  const somaBumps = orderbumps.reduce((s, b) => s + (b.amount || 0), 0);
  const valorProduto = (principal && valorItem(principal)) || Math.max(0, valor - somaBumps);

  // Tracking: trackProps (raiz) e, como reserva, a query string da URL do checkout
  let q = new URLSearchParams();
  try {
    q = new URL(String(p?.checkoutUrl ?? "")).searchParams;
  } catch { /* sem URL */ }
  const tr = lerTrack(p?.trackProps, t.trackProps, p?.tracking, t.tracking, p?.utm);
  const pega = (...ks: string[]) => primeiro(...ks.map((k) => tr[k]), ...ks.map((k) => q.get(k)));
  const criadoEm = dataIso(t.createdAt ?? t.created_at) ?? new Date().toISOString();
  const fbclid = pega("fbclid");
  const fbc = pega("fbc", "_fbc") ?? (fbclid ? `fb.1.${new Date(criadoEm).getTime()}.${fbclid}` : null);

  return {
    gateway: "wiven",
    id: `wiven_${t.id}`,
    status,
    metodo: metodo(t.paymentMethod ?? t.payment_method),
    tipo: p?.subscription ? "subscription" : null,
    valor,
    taxa,
    valorProduto,
    checkoutId: primeiro(p?.offerCode, principal?.offer?.code, principal?.product?.id),
    checkoutTitulo: principal ? nomeItem(principal) : null,
    orderbumps,
    clienteNome: txt(c.name),
    clienteEmail: c.email ? String(c.email).trim().toLowerCase() : null,
    clienteTelefone: txt(c.phone),
    clienteDocumento: primeiro(c.cpf, c.cnpj, c.internationalDocument, c.document),
    utmSource: pega("utm_source", "utmSource"),
    utmMedium: pega("utm_medium", "utmMedium"),
    utmCampaign: pega("utm_campaign", "utmCampaign"),
    utmContent: pega("utm_content", "utmContent"),
    utmTerm: pega("utm_term", "utmTerm"),
    fbc,
    fbp: pega("fbp", "_fbp"),
    ip: primeiro(tr.ip, tr.clientIp, tr.client_ip, c.ip),
    useragent: primeiro(tr.userAgent, tr.user_agent, tr.useragent, tr.ua),
    criadoEm,
    atualizadoEm: dataIso(t.payedAt ?? t.paidAt ?? t.updatedAt) ?? new Date().toISOString(),
    raw: { ...p, _kamify_v: VERSAO },
  };
}

/**
 * Recalcula, uma vez, os valores (total, taxa, order bumps) das vendas da Wiven gravadas por uma versão anterior
 * deste arquivo, a partir do aviso bruto guardado. Só mexe em valores: não reenvia nada para a Meta nem agenda avisos.
 * Roda em segundo plano após cada aviso.
 */
async function corrigirAntigas() {
  const linhas = (await sql`
    SELECT id, raw FROM vendas
    WHERE gateway = 'wiven' AND raw IS NOT NULL
      AND coalesce((raw->>'_kamify_v')::int, 0) < ${VERSAO}
    ORDER BY recebido_em DESC LIMIT 100`) as any[];
  for (const { id, raw } of linhas) {
    const v = converterWiven(raw);
    // aviso sem valor (ou que não dá para ler): mantém o que está gravado e só marca como conferido
    const valor = v?.valor || 0;
    await sql`
      UPDATE vendas SET
        taxa          = CASE WHEN ${valor}::int = 0 THEN taxa
                             WHEN ${v?.taxa || 0}::int > 0 THEN ${v?.taxa || 0}::int
                             WHEN valor <> ${valor}::int THEN 0 ELSE taxa END,
        valor         = CASE WHEN ${valor}::int > 0 THEN ${valor}::int ELSE valor END,
        valor_produto = CASE WHEN ${valor}::int > 0 THEN ${v?.valorProduto || 0}::int ELSE valor_produto END,
        orderbumps    = CASE WHEN ${v?.orderbumps.length || 0}::int > 0 THEN ${JSON.stringify(v?.orderbumps || [])}::jsonb ELSE orderbumps END,
        raw           = jsonb_set(raw, '{_kamify_v}', to_jsonb(${VERSAO}::int))
      WHERE id = ${id} AND coalesce((raw->>'_kamify_v')::int, 0) < ${VERSAO}`
      .catch((e) => console.error("[wiven] corrigir", id, e?.message));
  }
}

export async function GET() {
  return NextResponse.json({ ok: true, info: "Endpoint de webhook da Wiven. Use POST." });
}

export async function POST(req: NextRequest) {
  let p: any;
  try {
    p = await req.json();
  } catch {
    return NextResponse.json({ ok: false, erro: "JSON inválido" }, { status: 400 });
  }

  // 1. Token: a Wiven manda no corpo (`token`); aceita também no header por garantia.
  const esperado = process.env.WIVEN_WEBHOOK_TOKEN || "";
  const recebido = String(
    p?.token ?? req.headers.get("x-webhook-token") ?? (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""),
  ).trim();
  if (!esperado || !iguais(recebido, esperado)) {
    console.warn("[wiven] 401 token inválido", { tokenConfigurado: !!esperado, veioToken: !!recebido });
    return NextResponse.json({ ok: false, erro: "token inválido" }, { status: 401 });
  }

  await garantirSchema();
  const evento = String(p?.event ?? p?.type ?? "").toUpperCase();
  const semToken = { ...p, token: undefined }; // não guarda o token no banco

  // Toda visita ao checkout (com UTMs e/ou dados da pessoa) fica guardada para ligar depois
  // uma venda que voltou pelo WhatsApp ao anúncio de origem (lib/origem.ts).
  await registrarVisita("wiven", evento || null, semToken).catch((e) => console.error("[wiven] visita", e?.message));
  after(() => recuperarOrigensAntigas().catch((e) => console.error("[origem] antigas", e?.message)));

  // SESSION_CLIENT_UPDATED chega várias vezes por checkout e não é venda: não vai para o log.
  if (evento === "SESSION_CLIENT_UPDATED") return NextResponse.json({ ok: true, ignorado: evento });

  const t = p?.transaction ?? {};
  await sql`INSERT INTO webhook_log (gateway, payment_id, status, payload)
            VALUES ('wiven', ${txt(t.id)}, ${evento || "desconhecido"}, ${JSON.stringify(semToken)}::jsonb)`;

  after(() => corrigirAntigas().catch((e) => console.error("[wiven] corrigirAntigas", e?.message)));

  // Formato dos campos de valor e tracking (sem dados do cliente), para conferência
  const it0 = Array.isArray(p?.orderItems) ? p.orderItems[0] : undefined;
  console.log("[wiven] aviso", JSON.stringify({
    evento,
    metodo: t.paymentMethod,
    valores: { amount: t.amount, originalAmount: t.originalAmount, chargeAmount: t.chargeAmount, commissionAmount: t.commissionAmount },
    itens: Array.isArray(p?.orderItems) ? p.orderItems.length : null,
    item: it0 && typeof it0 === "object" ? Object.keys(it0) : [],
    raiz: Object.keys(p || {}),
    cliente: p?.client && typeof p.client === "object" ? Object.keys(p.client) : typeof p?.client,
    urlComUtm: /[?&]utm_/.test(String(p?.checkoutUrl ?? "")),
    trackProps: Array.isArray(p?.trackProps)
      ? p.trackProps.map((i: any) => i?.key ?? i?.name)
      : p?.trackProps && typeof p.trackProps === "object" ? Object.keys(p.trackProps) : typeof p?.trackProps,
  }));

  // 2. Carrinho abandonado
  if (evento === "SESSION_ABANDONED") {
    const c = p?.client ?? p?.data?.client ?? {};
    await sql`INSERT INTO carrinhos (gateway, nome, email, telefone, checkout_id, valor, payload)
              VALUES ('wiven', ${txt(c.name)}, ${txt(c.email)}, ${txt(c.phone)},
                      ${txt(p?.offerCode)}, ${valorDe(p?.data ?? p, ["amount", "total", "value"])},
                      ${JSON.stringify(semToken)}::jsonb)`;
    return NextResponse.json({ ok: true, tipo: "carrinho" });
  }

  const v = converterWiven(semToken);
  if (!v) {
    // Evento que não é de venda (ou novo): fica no webhook_log e responde 200 para a Wiven não reenviar.
    return NextResponse.json({ ok: true, ignorado: evento || "sem evento" });
  }

  const { venda, capi } = await registrarVenda(v);
  return NextResponse.json({ ok: true, id: venda.id, status: venda.status, taxa: venda.taxa, capi });
}

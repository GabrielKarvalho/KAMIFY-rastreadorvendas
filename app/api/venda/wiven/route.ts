import { NextRequest, NextResponse } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { iguais } from "@/lib/auth";
import { registrarVenda, txt } from "@/lib/vendas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/*
 * Webhook da Wiven → mesmo formato de venda da Wiapy (lib/vendas.ts).
 *
 * Confirmado (integração pública em produção com a Wiven):
 *   - o token vai NO CORPO do JSON, campo `token` (coluna "Token" em Integrações › Webhooks)
 *   - event: TRANSACTION_CREATED (PIX/boleto gerado), TRANSACTION_PAID, TRANSACTION_REFUNDED,
 *            TRANSACTION_CHARGED_BACK, SESSION_ABANDONED (carrinho abandonado)
 *   - transaction.id, transaction.orderItems[].product.id, client.name/email/phone, offerCode, checkoutUrl
 *
 * Valor, taxa, método e tracking: a doc da Wiven não estava acessível, então o código testa os nomes
 * mais prováveis. Todo aviso fica salvo em webhook_log (gateway = 'wiven') para conferir e ajustar.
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

const EM_REAIS = process.env.WIVEN_VALORES_EM_REAIS === "true";

/** Valor em centavos. Inteiro = centavos (padrão das gateways BR); decimal ou "29,90" = reais. */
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
  if (!v) return null;
  const d = new Date(typeof v === "number" && v < 1e12 ? v * 1000 : (v as any));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const ehBump = (i: any) =>
  !!(i?.isOrderBump || i?.orderBump || i?.is_order_bump || i?.bump ||
     /bump/i.test(String(i?.type ?? i?.kind ?? i?.origin ?? "")));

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
  const t = p?.transaction ?? p?.data?.transaction ?? {};
  const semToken = { ...p, token: undefined }; // não guarda o token no banco
  await sql`INSERT INTO webhook_log (gateway, payment_id, status, payload)
            VALUES ('wiven', ${txt(t.id)}, ${evento || "desconhecido"}, ${JSON.stringify(semToken)}::jsonb)`;

  // Só o evento e os NOMES dos campos (sem valores, sem dados do cliente), para conferir o formato da Wiven.
  const chaves = (o: any) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);
  console.log("[wiven] aviso", JSON.stringify({
    evento,
    raiz: chaves(p).filter((k) => k !== "token"),
    transaction: chaves(t),
    item: chaves(Array.isArray(t.orderItems) ? t.orderItems[0] : undefined),
    client: chaves(p?.client),
    tracking: chaves(p?.tracking ?? t.tracking ?? p?.utm ?? t.utm),
    tipos: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Array.isArray(v) ? "array" : typeof v])),
  }));

  const c = p?.client ?? t.client ?? p?.session?.client ?? p?.customer ?? {};

  // 2. Carrinho abandonado
  if (evento === "SESSION_ABANDONED") {
    await sql`INSERT INTO carrinhos (gateway, nome, email, telefone, checkout_id, valor, payload)
              VALUES ('wiven', ${txt(c.name)}, ${txt(c.email)}, ${txt(c.phone ?? c.mobile_phone)},
                      ${txt(p?.offerCode)}, ${valorDe(p?.session ?? p, ["amount", "total", "value"])},
                      ${JSON.stringify(semToken)}::jsonb)`;
    return NextResponse.json({ ok: true, tipo: "carrinho" });
  }

  const status = STATUS[evento];
  if (!status || !t.id) {
    // Evento que não é de venda (ou novo): fica no webhook_log e responde 200 para a Wiven não reenviar.
    return NextResponse.json({ ok: true, ignorado: evento || "sem evento" });
  }

  // 3. Itens: o principal e os order bumps
  const itens: any[] = Array.isArray(t.orderItems) ? t.orderItems : Array.isArray(t.items) ? t.items : [];
  const valorItem = (i: any) => {
    const unit = valorDe(i, ["total", "amount", "price", "value"]) || valorDe(i?.product, ["price", "amount"]);
    const qtd = Number(i?.quantity ?? 1) || 1;
    return i?.total !== undefined ? unit : unit * qtd;
  };
  const algumMarcado = itens.some(ehBump);
  const principal = algumMarcado ? itens.find((i) => !ehBump(i)) : itens[0];
  const bumpsItens = algumMarcado ? itens.filter(ehBump) : itens.slice(1);
  const orderbumps = bumpsItens.map((i) => ({
    id: primeiro(i?.product?.id, i?.productId, i?.id) ?? undefined,
    title: primeiro(i?.product?.name, i?.name, i?.title) ?? undefined,
    amount: valorItem(i),
  }));

  // 4. Valores
  const somaItens = itens.reduce((s, i) => s + valorItem(i), 0);
  const valor = valorDe(t, ["amount", "total", "totalAmount", "value", "price"]) || valorDe(p, ["amount", "total"]) || somaItens;
  let taxa = valorDe(t, ["fee", "fees", "platformFee", "totalFee", "fee_amount"]);
  if (!taxa) {
    const liquido = valorDe(t, ["netAmount", "net_amount", "net", "liquidAmount", "sellerAmount"]);
    if (liquido > 0 && liquido < valor) taxa = valor - liquido;
  }
  const valorProduto = principal ? valorItem(principal) : Math.max(0, valor - orderbumps.reduce((s, b) => s + (b.amount || 0), 0));

  // 5. Tracking: campos próprios, se houver; senão a query string da URL do checkout (UTMs que a landing repassou)
  const tr = p?.tracking ?? t.tracking ?? p?.utm ?? t.utm ?? p?.utms ?? p?.session?.tracking ?? p?.metadata ?? {};
  let q = new URLSearchParams();
  try {
    q = new URL(String(p?.checkoutUrl ?? t.checkoutUrl ?? p?.session?.checkoutUrl ?? "")).searchParams;
  } catch { /* sem URL */ }
  const utm = (k: string) => {
    const camel = "utm" + k[0].toUpperCase() + k.slice(1);
    return primeiro(tr[`utm_${k}`], tr[camel], tr[k], q.get(`utm_${k}`));
  };
  const criadoEm = dataIso(t.createdAt ?? t.created_at ?? p?.createdAt) ?? new Date().toISOString();
  const fbclid = primeiro(tr.fbclid, q.get("fbclid"));
  const fbc = primeiro(tr.fbc, tr._fbc, q.get("fbc")) ?? (fbclid ? `fb.1.${new Date(criadoEm).getTime()}.${fbclid}` : null);

  const { venda, capi } = await registrarVenda({
    gateway: "wiven",
    id: `wiven_${t.id}`,
    status,
    metodo: metodo(t.paymentMethod ?? t.payment_method ?? t.method ?? t.paymentType ?? p?.paymentMethod),
    tipo: txt(t.type ?? p?.offerType),
    valor,
    taxa,
    valorProduto,
    checkoutId: primeiro(p?.offerCode, t.offerCode, principal?.product?.id),
    checkoutTitulo: primeiro(principal?.product?.name, principal?.name, p?.offer?.name, p?.product?.name),
    orderbumps,
    clienteNome: txt(c.name),
    clienteEmail: c.email ? String(c.email).trim().toLowerCase() : null,
    clienteTelefone: txt(c.phone ?? c.mobile_phone ?? c.cellphone),
    clienteDocumento: txt(c.document ?? c.cpf ?? c.taxId ?? c.cpfCnpj),
    utmSource: utm("source"),
    utmMedium: utm("medium"),
    utmCampaign: utm("campaign"),
    utmContent: utm("content"),
    utmTerm: utm("term"),
    fbc,
    fbp: primeiro(tr.fbp, tr._fbp, q.get("fbp")),
    ip: primeiro(tr.ip, c.ip, t.ip, p?.ip, p?.session?.ip),
    useragent: primeiro(tr.userAgent, tr.user_agent, tr.useragent, c.userAgent, t.userAgent, p?.userAgent, p?.session?.userAgent),
    criadoEm,
    atualizadoEm: dataIso(t.paidAt ?? t.paid_at ?? t.updatedAt ?? t.updated_at) ?? new Date().toISOString(),
    raw: semToken,
  });

  return NextResponse.json({ ok: true, id: venda.id, status: venda.status, capi });
}

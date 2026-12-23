import { NextRequest, NextResponse, after } from "next/server";
import { sql, garantirSchema } from "@/lib/db";
import { iguais } from "@/lib/auth";
import { registrarVenda, txt, int } from "@/lib/vendas";
import { recuperarOrigensAntigas, registrarVisita } from "@/lib/origem";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


export async function GET() {
  return NextResponse.json({ ok: true, info: "Endpoint de webhook da Wiapy. Use POST." });
}

export async function POST(req: NextRequest) {
  // 1. Validação do token (header Authorization, com ou sem "Bearer ")
  const esperado = process.env.WIAPY_TOKEN || "";
  const recebido = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!esperado || !iguais(recebido, esperado)) {
    return NextResponse.json({ ok: false, erro: "token inválido" }, { status: 401 });
  }

  let p: any;
  try {
    p = await req.json();
  } catch {
    return NextResponse.json({ ok: false, erro: "JSON inválido" }, { status: 400 });
  }

  await garantirSchema();
  const pay = p?.payment;
  await registrarVisita("wiapy", txt(pay?.status) ?? "carrinho", p).catch((e) => console.error("[wiapy] visita", e?.message));
  after(() => recuperarOrigensAntigas().catch((e) => console.error("[origem] antigas", e?.message)));
  await sql`INSERT INTO webhook_log (gateway, payment_id, status, payload)
            VALUES ('wiapy', ${txt(pay?.id)}, ${txt(pay?.status) ?? "carrinho"}, ${JSON.stringify(p)}::jsonb)`;

  // 2. Carrinho abandonado (payment = null)
  if (!pay || !pay.id) {
    const c = p?.customer ?? {};
    await sql`INSERT INTO carrinhos (gateway, nome, email, telefone, checkout_id, valor, payload)
              VALUES ('wiapy', ${txt(c.name)}, ${txt(c.email)}, ${txt(c.mobile_phone)},
                      ${txt(p?.checkout?.id)}, ${int(p?.checkout?.amount)}, ${JSON.stringify(p)}::jsonb)`;
    return NextResponse.json({ ok: true, tipo: "carrinho" });
  }

  // 3. Grava/atualiza a venda, CAPI e aviso de PIX (lib/vendas.ts, comum a todas as gateways)
  const c = p.customer ?? {};
  const t = p.tracking ?? {};
  const ck = p.checkout ?? {};
  const { venda, capi } = await registrarVenda({
    gateway: "wiapy",
    id: String(pay.id),
    status: String(pay.status || "unpaid"),
    metodo: txt(pay.payment_method),
    tipo: txt(pay.type),
    valor: int(pay.amount ?? ck.amount),
    taxa: int(pay.fee),
    valorProduto: int(ck.amount),
    checkoutId: txt(ck.id),
    checkoutTitulo: txt(ck.title),
    orderbumps: Array.isArray(ck.orderbump) ? ck.orderbump : [],
    clienteNome: txt(c.name),
    clienteEmail: txt(c.email),
    clienteTelefone: txt(c.mobile_phone),
    clienteDocumento: txt(c.document),
    utmSource: txt(t.utm_source),
    utmMedium: txt(t.utm_medium),
    utmCampaign: txt(t.utm_campaign),
    utmContent: txt(t.utm_content),
    utmTerm: txt(t.utm_term),
    fbc: txt(t.fbc),
    fbp: txt(t.fbp),
    ip: txt(t.ip),
    useragent: txt(t.useragent),
    criadoEm: txt(pay.dt_create) ?? new Date().toISOString(),
    atualizadoEm: txt(pay.dt_update) ?? new Date().toISOString(),
    raw: p,
  });

  return NextResponse.json({ ok: true, id: venda.id, status: venda.status, capi });
}

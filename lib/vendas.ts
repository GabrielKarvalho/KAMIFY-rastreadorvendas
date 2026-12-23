import { after } from "next/server";
import { agendarAviso } from "@/lib/avisos";
import { sql } from "@/lib/db";
import { enviarPurchase, type VendaCapi } from "@/lib/meta";
import { herdarOrigem } from "@/lib/origem";

/**
 * Formato único de venda, independente da gateway.
 * Status e método usam os mesmos valores que o painel já entende:
 *   status: paid | unpaid | refunded | chargedback | credit_card_declined
 *   metodo: pix | credit_card | billet
 */
export type VendaEntrada = {
  gateway: string;
  id: string; // único entre gateways (a Wiven usa o prefixo "wiven_")
  status: string;
  metodo: string | null;
  tipo: string | null;
  valor: number; // centavos
  taxa: number; // centavos
  valorProduto: number; // centavos
  checkoutId: string | null;
  checkoutTitulo: string | null;
  orderbumps: { id?: string; title?: string; amount?: number }[];
  clienteNome: string | null;
  clienteEmail: string | null;
  clienteTelefone: string | null;
  clienteDocumento: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  fbc: string | null;
  fbp: string | null;
  ip: string | null;
  useragent: string | null;
  criadoEm: string;
  atualizadoEm: string;
  raw: unknown;
  /** preenchido por herdarOrigem: de qual visita/venda vieram as UTMs */
  utmHerdadaDe?: string | null;
};

const STATUS_FINAIS = ["paid", "refunded", "chargedback"];

export const txt = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));
export const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);

/** Grava/atualiza a venda, envia o Purchase pela CAPI (uma vez) e agenda o aviso de PIX pendente. */
export async function registrarVenda(entrada: VendaEntrada) {
  // veio sem anúncio (ex.: link mandado no WhatsApp)? herda a origem da visita anterior da mesma pessoa
  const v = await herdarOrigem(entrada);
  const pagoEm = v.status === "paid" ? v.atualizadoEm : null;

  const [venda] = (await sql`
    INSERT INTO vendas (
      id, gateway, status, metodo, tipo, valor, taxa, valor_produto, checkout_id, checkout_titulo, orderbumps,
      cliente_nome, cliente_email, cliente_telefone, cliente_documento,
      utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbc, fbp, ip, useragent,
      criado_em, atualizado_em, pago_em, raw, utm_herdada_de
    ) VALUES (
      ${v.id}, ${v.gateway}, ${v.status}, ${v.metodo}, ${v.tipo},
      ${v.valor}, ${v.taxa}, ${v.valorProduto},
      ${v.checkoutId}, ${v.checkoutTitulo}, ${JSON.stringify(v.orderbumps)}::jsonb,
      ${v.clienteNome}, ${v.clienteEmail}, ${v.clienteTelefone}, ${v.clienteDocumento},
      ${v.utmSource}, ${v.utmMedium}, ${v.utmCampaign}, ${v.utmContent}, ${v.utmTerm},
      ${v.fbc}, ${v.fbp}, ${v.ip}, ${v.useragent},
      ${v.criadoEm}, ${v.atualizadoEm}, ${pagoEm}, ${JSON.stringify(v.raw)}::jsonb, ${v.utmHerdadaDe ?? null}
    )
    ON CONFLICT (id) DO UPDATE SET
      -- não deixa um "unpaid"/"declined" atrasado sobrescrever um status final
      status = CASE
        WHEN vendas.status = ANY(${STATUS_FINAIS}) AND EXCLUDED.status NOT IN ('paid','refunded','chargedback')
          THEN vendas.status
        ELSE EXCLUDED.status END,
      metodo        = COALESCE(EXCLUDED.metodo, vendas.metodo),
      valor         = CASE WHEN EXCLUDED.valor > 0 THEN EXCLUDED.valor ELSE vendas.valor END,
      taxa          = CASE WHEN EXCLUDED.taxa > 0 THEN EXCLUDED.taxa ELSE vendas.taxa END,
      orderbumps    = CASE WHEN jsonb_array_length(EXCLUDED.orderbumps) > 0 THEN EXCLUDED.orderbumps ELSE vendas.orderbumps END,
      checkout_id     = COALESCE(vendas.checkout_id, EXCLUDED.checkout_id),
      checkout_titulo = COALESCE(vendas.checkout_titulo, EXCLUDED.checkout_titulo),
      cliente_nome      = COALESCE(EXCLUDED.cliente_nome, vendas.cliente_nome),
      cliente_email     = COALESCE(EXCLUDED.cliente_email, vendas.cliente_email),
      cliente_telefone  = COALESCE(EXCLUDED.cliente_telefone, vendas.cliente_telefone),
      cliente_documento = COALESCE(EXCLUDED.cliente_documento, vendas.cliente_documento),
      utm_herdada_de = CASE WHEN vendas.utm_campaign IS NULL AND vendas.utm_content IS NULL THEN EXCLUDED.utm_herdada_de ELSE vendas.utm_herdada_de END,
      utm_source    = COALESCE(vendas.utm_source, EXCLUDED.utm_source),
      utm_medium    = COALESCE(vendas.utm_medium, EXCLUDED.utm_medium),
      utm_campaign  = COALESCE(vendas.utm_campaign, EXCLUDED.utm_campaign),
      utm_content   = COALESCE(vendas.utm_content, EXCLUDED.utm_content),
      utm_term      = COALESCE(vendas.utm_term, EXCLUDED.utm_term),
      fbc           = COALESCE(vendas.fbc, EXCLUDED.fbc),
      fbp           = COALESCE(vendas.fbp, EXCLUDED.fbp),
      ip            = COALESCE(vendas.ip, EXCLUDED.ip),
      useragent     = COALESCE(vendas.useragent, EXCLUDED.useragent),
      criado_em     = LEAST(vendas.criado_em, EXCLUDED.criado_em),
      atualizado_em = GREATEST(vendas.atualizado_em, EXCLUDED.atualizado_em),
      pago_em       = COALESCE(vendas.pago_em, EXCLUDED.pago_em),
      raw           = EXCLUDED.raw,
      recebido_em   = now()
    RETURNING *`) as any[];

  // Purchase na API de Conversões — só uma vez por venda (trava atômica)
  let capi = "não aplicável";
  const capiAtivo =
    !!process.env.META_ACCESS_TOKEN && !!process.env.META_PIXEL_ID && process.env.META_CAPI_ATIVO !== "false";
  if (!capiAtivo) {
    capi = "desativado";
  } else if (venda.status === "paid" && !venda.capi_enviado_em) {
    const [trava] = (await sql`
      UPDATE vendas SET capi_enviado_em = now()
      WHERE id = ${venda.id} AND capi_enviado_em IS NULL RETURNING id`) as any[];
    if (trava) {
      const r = await enviarPurchase(venda as VendaCapi);
      if (r.ok) {
        await sql`UPDATE vendas SET capi_resposta = ${r.resposta} WHERE id = ${venda.id}`;
        capi = "enviado";
      } else {
        // libera para nova tentativa no próximo webhook / reenvio manual
        await sql`UPDATE vendas SET capi_enviado_em = NULL, capi_resposta = ${"ERRO: " + r.resposta}
                  WHERE id = ${venda.id}`;
        capi = "erro";
        console.error("CAPI falhou", venda.id, r.resposta);
      }
    }
  } else if (venda.capi_enviado_em) {
    capi = "já enviado";
  }

  // PIX gerado e não pago: agenda o aviso de recuperação para a hora exata (fila da Vercel)
  if (venda.status === "unpaid" && venda.metodo === "pix" && !venda.rec_notificado_em) {
    after(() =>
      agendarAviso(String(venda.id), venda.criado_em).catch((e) =>
        console.error("agendar aviso falhou", venda.id, e?.message),
      ),
    );
  }

  return { venda, capi };
}

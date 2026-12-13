import { NextRequest, NextResponse } from "next/server";
import { iguais } from "@/lib/auth";
import { executarRegrasDevidas } from "@/lib/regras";
import { executarRegrasGasto } from "@/lib/regras-gasto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Chamado a cada 5 min pelo GitHub Actions: reserva das regras de orçamento e execução das regras de gasto.
 * Se CRON_SECRET estiver definido, exige ?chave=... ou header Authorization: Bearer ...
 */
export async function GET(req: NextRequest) {
  const segredo = process.env.CRON_SECRET;
  if (segredo) {
    const veio = req.nextUrl.searchParams.get("chave") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!iguais(veio, segredo)) return NextResponse.json({ ok: false }, { status: 401 });
  }
  const feitas = await executarRegrasDevidas();
  // regras de gasto ("gastou R$ X sem venda → pausa"): independentes das de orçamento
  const gasto = await executarRegrasGasto().catch((e) => [`erro: ${e?.message || e}`]);
  return NextResponse.json({ ok: true, feitas, gasto });
}

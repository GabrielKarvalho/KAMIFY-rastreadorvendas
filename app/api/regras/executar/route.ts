import { NextRequest, NextResponse } from "next/server";
import { iguais } from "@/lib/auth";
import { executarRegrasDevidas } from "@/lib/regras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reserva do agendamento: chamado a cada 5 min pelo GitHub Actions.
 * Se CRON_SECRET estiver definido, exige ?chave=... ou header Authorization: Bearer ...
 */
export async function GET(req: NextRequest) {
  const segredo = process.env.CRON_SECRET;
  if (segredo) {
    const veio = req.nextUrl.searchParams.get("chave") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!iguais(veio, segredo)) return NextResponse.json({ ok: false }, { status: 401 });
  }
  const feitas = await executarRegrasDevidas();
  return NextResponse.json({ ok: true, feitas });
}

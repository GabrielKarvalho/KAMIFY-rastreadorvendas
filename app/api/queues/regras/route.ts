import { handleCallback } from "@vercel/queue";
import { executarRegrasDevidas } from "@/lib/regras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Consumidor da fila "regras-orcamento": chega no horário exato da regra (ex.: 23:50). */
export const POST = handleCallback<{ hora?: string; dia?: string }>(async (msg) => {
  const r = await executarRegrasDevidas();
  console.log("regras-orcamento", msg?.dia, msg?.hora, r.length ? r.join(" | ") : "nada a fazer");
});

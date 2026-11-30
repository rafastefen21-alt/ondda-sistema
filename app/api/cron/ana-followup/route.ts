/**
 * POST /api/cron/ana-followup — vendas e follow-up da Ana, a cada 15 minutos.
 *
 * O plano da Vercel só permite um cron por dia, então quem chama é o agendador
 * do próprio banco (pg_cron). A senha é gerada e guardada no banco, fora do
 * schema público; ninguém precisa conhecê-la.
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { rodarFollowUps } from "@/lib/ia/ana-followup";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function autorizado(req: NextRequest): Promise<boolean> {
  const recebida = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (recebida.length < 32) return false;
  const r = await prisma.$queryRaw<{ token: string }[]>`select token from interno.agendador where nome = 'ana-followup'`.catch(() => []);
  const esperada = r[0]?.token ?? "";
  const a = crypto.createHash("sha256").update(recebida).digest();
  const b = crypto.createHash("sha256").update(esperada).digest();
  return esperada.length >= 32 && crypto.timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  if (!(await autorizado(req))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  try {
    const resumo = await rodarFollowUps();
    if (Object.keys(resumo).length) console.log("[FOLLOW-UP] passada", resumo);
    return NextResponse.json({ ok: true, resumo });
  } catch (err) {
    console.error("[FOLLOW-UP] passada falhou", err);
    return NextResponse.json({ error: "falhou" }, { status: 500 });
  }
}

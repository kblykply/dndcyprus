// app/api/cron/clarity/route.ts
// Clarity günlük birikimi: Vercel Cron (vercel.json, her gün 03:00 UTC = 06:00 Kıbrıs) son 24 saati çeker.
// Yetki: CRON_SECRET varsa Bearer, yoksa yalnız Vercel Cron istemcisi. Yanıtta yalnız sayılar.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { clarityConfigured, cyprusDay } from "@/lib/clarity";
import { syncClarity } from "@/lib/clarity-sync";
import { prisma } from "@/lib/prisma";
import { acquireSyncLock, releaseSyncLock } from "@/lib/sync-lock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let lastRun = 0;

function authorized(req: NextRequest) {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (secret) return req.headers.get("authorization") === `Bearer ${secret}`;
  // Anahtar yoksa yalnız yerel geliştirmede açık (1.12): önizleme ya da anahtarı silinmiş yayında taklit edilebilen
  // "vercel-cron" tarayıcı adıyla herkes yedek / sabah özeti e-postası tetikleyebiliyordu.
  return process.env.NODE_ENV !== "production" && /vercel-cron/i.test(req.headers.get("user-agent") || "");
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(process.env.DATABASE_URL || "").trim() || !clarityConfigured()) return NextResponse.json({ ok: true, skipped: "not-configured" });
  if (Date.now() - lastRun < 6 * 3600 * 1000) return NextResponse.json({ ok: true, skipped: "recent" });
  lastRun = Date.now();
  // 06:00 Kıbrıs'ta çekilen son 24 saatin çoğu önceki güne ait → o günün tarihiyle saklanır
  const day = cyprusDay(new Date(Date.now() - 12 * 3600 * 1000));
  // Clarity günde 10 istek verir: bellekteki sınır sunucu kopyası başına olduğu için tekrar çağrılar hakkı bitirebiliyordu (30.11);
  // o günün kaydı son 6 saatte alındıysa ya da başka çalışma sürüyorsa atlanır
  const last = await prisma.claritySnapshot.findFirst({ where: { day }, orderBy: { fetchedAt: "desc" }, select: { fetchedAt: true } }).catch(() => null);
  if (last && Date.now() - last.fetchedAt.getTime() < 6 * 3600 * 1000) return NextResponse.json({ ok: true, skipped: "recent" });
  if (!(await acquireSyncLock("clarity", 120_000))) return NextResponse.json({ ok: true, skipped: "busy" });
  try {
    const r = await syncClarity(day);
    if (!r.saved.length) lastRun = 0;
    // hiçbir şey kaydedilemediyse (Clarity 429/401) 502: Vercel görev günlüğünde başarılı görünüp gözden kaçmasın (1.12)
    return NextResponse.json({ ok: r.saved.length > 0, day, saved: r.saved.length, errors: r.errors.length }, { status: r.saved.length ? 200 : 502 });
  } catch (error) {
    const e = error as { code?: unknown; name?: unknown } | null;
    console.error("CLARITY_SYNC_ERROR", { code: e?.code, name: e?.name });
    lastRun = 0;
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  } finally {
    await releaseSyncLock("clarity");
  }
}

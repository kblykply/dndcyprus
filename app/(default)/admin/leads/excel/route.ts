// app/(default)/admin/leads/excel/route.ts
// Paneldeki görünümün (durum sekmesi + filtreler) Excel'de açılan CSV'si: durum ve iç notlar dahil.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { ADMIN_SESSION_COOKIE } from "@/lib/admin-session";
import { activeAdminSession } from "@/lib/admin-auth";
import { leadsToCsv } from "@/lib/lead-backup";
import { filterLeads } from "@/lib/lead-status";
import { quickFilter } from "@/lib/lead-view";
import { loadMetaMsgState } from "@/lib/meta-messages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await activeAdminSession(req.cookies.get(ADMIN_SESSION_COOKIE)?.value))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sp = req.nextUrl.searchParams;
  const [rows, msgState] = await Promise.all([
    prisma.contactMessage.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], include: { notes: { orderBy: { createdAt: "asc" } } } }),
    loadMetaMsgState(),
  ]);
  const one = (k: string) => sp.get(k) || undefined;
  const filtered = filterLeads(rows, {
    durum: sp.get("durum") || undefined,
    q: sp.get("q") || undefined,
    proje: sp.get("proje") || undefined,
    kaynak: sp.get("kaynak") || undefined,
    donem: sp.get("donem") || undefined,
  });
  // ekrandaki hızlı filtreler de (Bugün aranacaklar, sorumlu, cevap bekleyen, numara vermedi)
  const list = quickFilter(filtered, { takip: one("takip"), sorumlu: one("sorumlu"), mesaj: one("mesaj") }, msgState);
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Famagusta" });
  return new NextResponse(leadsToCsv(list), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="dndcyprus-satis-talepleri-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

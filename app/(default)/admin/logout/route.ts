// app/admin/logout/route.ts
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { safeAdminNext } from "@/lib/admin-session";

export async function GET(req: NextRequest) {
  // oturumu düşen kişi (hesap kapatıldı vb.) girişten sonra gittiği sayfaya döner; yalnız /admin altı (açık yönlendirme yok)
  const next = req.nextUrl.searchParams.get("next");
  const url = new URL("/admin/login", req.url);
  if (next) url.searchParams.set("next", safeAdminNext(next));
  const res = NextResponse.redirect(url);

  // Cookie'yi net şekilde sil
  res.cookies.delete("admin_session");

  return res;
}

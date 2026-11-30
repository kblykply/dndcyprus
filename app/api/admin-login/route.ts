// app/api/admin-login/route.ts
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE,
  createAdminSession,
  safeAdminNext,
  safeEqual,
} from "../../../lib/admin-session";

export async function POST(req: NextRequest) {
  const formData = await req.formData();
  const username = String(formData.get("username") || "");
  const password = String(formData.get("password") || "");
  const nextPath = safeAdminNext(String(formData.get("next") || ""));

  // Deneme sınırı (1.12): veritabanı varsa 15 dakikada aynı adresten 10 / aynı kullanıcı adına 20 hatadan sonra giriş denenmez.
  // Veritabanına 2 saniyede ulaşılamazsa sınır atlanır (geçici kesinti kimseyi kilitlemesin).
  const limit = process.env.DATABASE_URL ? await import("../../../lib/login-limit").catch(() => null) : null;
  const ip = limit ? limit.clientIp(req.headers) : "";
  const quick = <T,>(p: Promise<T>, fallback: T) =>
    Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), 2000))]);
  if (limit && (await quick(limit.loginBlocked(ip, username), false))) {
    await new Promise((r) => setTimeout(r, 800));
    const url = new URL("/admin/login", req.nextUrl.origin);
    url.searchParams.set("error", "cok");
    url.searchParams.set("next", nextPath);
    return NextResponse.redirect(url, 303);
  }

  const ADMIN_USER = process.env.ADMIN_USER;
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

  const valid =
    !!ADMIN_USER &&
    !!ADMIN_PASSWORD &&
    safeEqual(username, ADMIN_USER) &&
    safeEqual(password, ADMIN_PASSWORD);

  // ortamdaki yönetici değilse panelden açılan kullanıcılar (ör. Talha, satış rolü)
  let session = valid ? await createAdminSession() : null;
  if (!session && !valid && username && password && process.env.DATABASE_URL) {
    // veritabanı yalnız gerektiğinde yüklenir (ortam yöneticisi girişi veritabanına dokunmaz)
    const { authenticatePanelUser } = await import("../../../lib/panel-users");
    const who = await authenticatePanelUser(username, password).catch(() => null);
    if (who) session = await createAdminSession(who);
  }

  if (session) {
    if (limit) await quick(limit.clearLoginFailures(username), undefined);
    // 303: POST sonrası hedefe GET ile git
    const res = NextResponse.redirect(new URL(nextPath, req.nextUrl.origin), 303);
    res.cookies.set(ADMIN_SESSION_COOKIE, session, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      // lax: e-postadaki (Gmail vb.) panel bağlantısına tıklayınca oturum gelir; başka siteden POST'ta yine gönderilmez
      sameSite: "lax",
      path: "/",
      maxAge: ADMIN_SESSION_MAX_AGE,
    });
    return res;
  }

  // Deneme-yanılmayı yavaşlat ve say
  if (limit) await quick(limit.recordLoginFailure(ip, username), undefined);
  await new Promise((r) => setTimeout(r, 800));

  const url = new URL("/admin/login", req.nextUrl.origin);
  url.searchParams.set("error", "1");
  url.searchParams.set("next", nextPath);
  return NextResponse.redirect(url, 303);
}

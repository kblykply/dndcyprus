// middleware.ts
import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_SESSION_COOKIE, readAdminSession, roleAllows } from "./lib/admin-session";

const LOCALE_COOKIE = "locale";

const SUPPORTED = ["tr", "en", "de", "ru", "pl"] as const;
type Supported = (typeof SUPPORTED)[number];
const DEFAULT: Supported = "tr";
const isSupported = (v: string | undefined): v is Supported => !!v && (SUPPORTED as readonly string[]).includes(v);

function pickLocale(req: NextRequest): Supported {
  const saved = req.cookies.get(LOCALE_COOKIE)?.value;
  if (isSupported(saved)) return saved;

  // Accept-Language sırası/q değeri önemlidir: "tr-TR,tr;q=0.9,en;q=0.8" Türkçe tercih eder.
  // Eskiden başlıkta herhangi bir yerde "en" geçmesi /en'e yolluyordu.
  const prefs = (req.headers.get("accept-language") || "")
    .toLowerCase()
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { lang: tag.split("-")[0], q: q ? Number(q.slice(2)) || 0 : 1, i };
    })
    .filter((p) => p.lang && p.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { lang } of prefs) {
    if (isSupported(lang)) return lang;
  }
  // tarayıcı dil bildirdi ama desteklenmiyor (fr, fa, zh…): sitenin hreflang x-default'u İngilizce (1.12); dil bildirmeyen → tr
  return prefs.length ? "en" : DEFAULT;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // bozuk yüzde kodlaması (%E0%A4, Latin-1 "%FC"): dinamik sayfalar çözerken 500 veriyordu → 404 (1.12)
  try {
    decodeURIComponent(pathname);
  } catch {
    const first = pathname.split("/")[1];
    const url = req.nextUrl.clone();
    url.pathname = `/${isSupported(first) ? first : DEFAULT}/sayfa-bulunamadi`;
    url.search = "";
    return NextResponse.rewrite(url);
  }

  /* ---------------- ADMIN GUARD ---------------- */
  if (pathname.startsWith("/admin")) {
    // panel düzeni oturumu düşen kişiyi girişten sonra aynı sayfaya döndürebilsin diye istenen yol isteğe eklenir
    const pass = () => {
      const h = new Headers(req.headers);
      h.set("x-admin-path", `${pathname}${req.nextUrl.search}`);
      return NextResponse.next({ request: { headers: h } });
    };
    // Eskiden çerezin yalnızca varlığına bakılıyordu; artık imza doğrulanıyor.
    const session = await readAdminSession(req.cookies.get(ADMIN_SESSION_COOKIE)?.value);
    const isLoggedIn = !!session;

    // şifre belirleme bağlantısı girişsiz açılır (bağlantıdaki tek kullanımlık anahtar sayfada doğrulanır)
    if (pathname === "/admin/sifre") return pass();

    if (pathname.startsWith("/admin/login") || pathname.startsWith("/admin/logout")) {
      if (pathname.startsWith("/admin/login") && isLoggedIn) {
        const url = req.nextUrl.clone();
        url.pathname = "/admin/bugun";
        url.search = "";
        return NextResponse.redirect(url);
      }
      return pass();
    }

    if (!isLoggedIn) {
      const loginUrl = req.nextUrl.clone();
      loginUrl.pathname = "/admin/login";
      loginUrl.search = "";
      // sorgu da korunur: e-postadaki "Panelde aç" (?id=…) ya da filtreli bağlantı girişten sonra aynı yere döner
      loginUrl.searchParams.set("next", `${pathname}${req.nextUrl.search}`);
      const res = NextResponse.redirect(loginUrl);
      // yalnız gelen çerez geçersizse silinir: çerez hiç gelmediyse (ör. başka siteden tıklanan bağlantı) tarayıcıdaki geçerli
      // oturuma dokunulmaz (30.11: eskiden her durumda silinip kişi oturumdan atılıyordu)
      if (req.cookies.get(ADMIN_SESSION_COOKIE)?.value) res.cookies.delete(ADMIN_SESSION_COOKIE);
      return res;
    }

    // satış rolü yalnız satış sayfalarına (sunucu eylemleri de aynı yola POST edilir: onlar da kapanır)
    if (session && !roleAllows(session.role, pathname)) {
      const url = req.nextUrl.clone();
      url.pathname = "/admin/bugun";
      url.search = "";
      return NextResponse.redirect(url);
    }

    // /admin → Bugün ekranı (sunucu yönlendirmesi: sayfanın iskeleti görünmeden)
    if (pathname === "/admin" || pathname === "/admin/") {
      const url = req.nextUrl.clone();
      url.pathname = "/admin/bugun";
      url.search = "";
      return NextResponse.redirect(url);
    }

    return pass();
  }

  /* ---------------- ROOT → /tr veya /en ---------------- */
  // "/" eskiden içerik veriyordu ve /en ile aynıydı (yinelenen içerik).
  if (pathname === "/") {
    const locale = pickLocale(req);
    const url = req.nextUrl.clone();
    url.pathname = `/${locale}`;
    const res = NextResponse.redirect(url);
    if (locale !== DEFAULT) {
      res.cookies.set(LOCALE_COOKIE, locale, { path: "/", maxAge: 60 * 60 * 24 * 365 });
    }
    return res;
  }

  return NextResponse.next();
}

export const config = {
  // _next, api ve uzantılı dosyalar (pdf, jpg, tours/…/index.html) hariç tüm sayfalar
  matcher: ["/((?!_next/|api/|.*\\.[a-zA-Z0-9]+$).*)"],
};

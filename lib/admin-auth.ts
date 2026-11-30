// lib/admin-auth.ts — panel sunucu eylemleri için ortak oturum ve "yazan" bilgisi (yalnız sunucu)
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_SESSION_COOKIE, ADMIN_SESSION_MAX_AGE, readAdminSession, type AdminSession } from "./admin-session";
import { panelUserStillValid } from "./panel-users";

export const AUTHOR_COOKIE = "admin_author";

/** Ortamdaki yöneticinin çerezi eski biçimdedir ("<bitiş>.<imza>"); panel kullanıcılarınınki kullanıcı adını taşır */
const ENV_ADMIN_COOKIE = /^[1-9]\d*\.[a-f0-9]{64}$/;

/**
 * İmzası geçerli VE (panel kullanıcısıysa) hesabı hâlâ açık oturum. Middleware veritabanına bakamaz (edge); silinen ya da
 * girişi kapatılan kişinin çerezi bu denetimle hemen geçersiz olur (panel düzeni, eylemler ve Excel indirme bunu kullanır).
 */
export async function activeAdminSession(value: string | undefined | null): Promise<AdminSession | null> {
  const s = await readAdminSession(value);
  if (!s || ENV_ADMIN_COOKIE.test(value || "")) return s;
  // oturumun açıldığı an (bitiş − 8 saat): şifre değişince / giriş kapatılınca / hesap yeniden açılınca eski oturumlar düşer
  const issuedAt = Number(String(value).split(".")[0]) - ADMIN_SESSION_MAX_AGE * 1000;
  return (await panelUserStillValid(s.user, s.role, issuedAt)) ? s : null;
}

type CookieStore = Awaited<ReturnType<typeof cookies>>;

/**
 * Panel sayfası ve eylemi başında: imza yoksa giriş sayfasına; imza var ama hesap silinmiş / kapatılmış / şifresi değişmişse
 * çıkışa (çerez silinir, girişten sonra aynı yere dönülür). Menüden sayfa değiştirirken (Link) ortak düzen yeniden çalışmadığı
 * için denetim her sayfada yapılır (30.11: kapatılan kişi menüden gezince talepleri görmeye devam ediyordu).
 */
export async function ensurePanelSession(store: CookieStore, login: string) {
  const value = store.get(ADMIN_SESSION_COOKIE)?.value;
  if (!(await readAdminSession(value))) redirect(login);
  if (!(await activeAdminSession(value))) {
    // girişten sonra tam olarak istenen sayfaya (sorgusuyla, ör. ?id=123) dönülsün: middleware'in eklediği yol; yoksa sayfanın verdiği
    const asked = (await headers()).get("x-admin-path");
    const next = asked?.startsWith("/admin") ? asked : new URL(login, "https://panel.invalid").searchParams.get("next") || "/admin/bugun";
    redirect(`/admin/logout?${new URLSearchParams({ next })}`);
  }
}

/** Sunucu eylemleri doğrudan POST ile de çağrılabilir: her eylem oturumu yeniden doğrular */
export async function requireAdmin(next = "/admin") {
  const store = await cookies();
  await ensurePanelSession(store, `/admin/login?next=${encodeURIComponent(next)}`);
  return store;
}

export function authorFromCookies(store: Awaited<ReturnType<typeof cookies>>) {
  const saved = store.get(AUTHOR_COOKIE)?.value;
  if (saved) {
    try {
      return decodeURIComponent(saved).slice(0, 60);
    } catch {
      /* bozuk çerez */
    }
  }
  return (process.env.ADMIN_USER || "Yönetici").slice(0, 60);
}

/** Geçerli panel oturumu (kullanıcı, ad, rol) */
export async function currentAdmin(store?: Awaited<ReturnType<typeof cookies>>): Promise<AdminSession | null> {
  const st = store ?? (await cookies());
  return activeAdminSession(st.get(ADMIN_SESSION_COOKIE)?.value);
}

/** Yalnız yönetici: satış rolü yönetici sayfasına/eylemine gelirse Bugün'e döner */
export async function requireRole(role: "admin", next = "/admin") {
  const store = await requireAdmin(next);
  const s = await currentAdmin(store);
  if (!s || s.role !== role) redirect("/admin/bugun");
  return { store, session: s };
}

/**
 * İçerik (site yazıları/görselleri) eylemleri: yalnız yönetici rolü. Middleware rol denetimi noktalı yolları (ör. /x.y) atladığı
 * için eylemin kendisi de denetler (30.11). Panelden açılan yönetici kendi adıyla yazar; ortamdaki yönetici "yazan" çerezindeki
 * adla (yoksa ADMIN_USER) — eskiden herkes çerezdeki ada yazılıyordu.
 */
export async function contentEditor() {
  const { store, session } = await requireRole("admin", "/admin/icerik");
  const author = session.user !== (process.env.ADMIN_USER || "Yönetici").slice(0, 60) ? session.name.slice(0, 60) : authorFromCookies(store);
  return { store, session, author };
}

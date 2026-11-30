// lib/admin-auth.ts — panel sunucu eylemleri için ortak oturum ve "yazan" bilgisi (yalnız sunucu)
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_SESSION_COOKIE, readAdminSession, type AdminSession } from "./admin-session";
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
  return (await panelUserStillValid(s.user, s.role)) ? s : null;
}

/** Sunucu eylemleri doğrudan POST ile de çağrılabilir: her eylem oturumu yeniden doğrular */
export async function requireAdmin(next = "/admin") {
  const store = await cookies();
  if (!(await activeAdminSession(store.get(ADMIN_SESSION_COOKIE)?.value))) redirect(`/admin/login?next=${encodeURIComponent(next)}`);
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

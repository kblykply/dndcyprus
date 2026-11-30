// lib/panel-users.ts
// Panel kullanıcıları (27.11.2026): ortamdaki yöneticinin (ADMIN_USER) dışında, yöneticinin panelden açtığı kişiler
// (ör. mesajlara cevap veren Talha). Ayrı tablo gerekmesin diye SyncState "panel-users" satırında durur; şifre scrypt ile
// tuzlanmış özet olarak saklanır, hiçbir yerde düz yazılmaz. Yalnız sunucu (Node).
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { prisma } from "@/lib/prisma";
import type { PanelRole } from "@/lib/admin-session";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const PANEL_USERS_KEY = "panel-users";

export type PanelUser = {
  user: string;
  name: string;
  role: PanelRole;
  /** sabah özeti ve cevap bekleyen mesaj e-postaları buraya da gider (boşsa gitmez) */
  email?: string;
  active: boolean;
  /** boşsa kişi henüz şifresini belirlemedi (davet bağlantısı bekliyor) */
  hash: string;
  /** davet / şifre yenileme bağlantısı: yalnız özeti saklanır, tek kullanımlık, süreli */
  invite?: { h: string; exp: string };
  createdAt: string;
  lastLoginAt?: string;
  /** bu andan önce açılan oturumlar geçersiz (şifre değişti / giriş kapatıldı) */
  sessionsFrom?: string;
};

export const ROLE_LABEL: Record<PanelRole, string> = { admin: "Yönetici", satis: "Satış (mesaj / arama)" };

/** Kullanıcı adı: küçük harf, rakam, nokta, tire, alt çizgi; 3–30 karakter */
export function cleanUsername(v: unknown) {
  const u = String(v ?? "").trim().toLocaleLowerCase("tr-TR").replace(/ı/g, "i").replace(/ş/g, "s").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c");
  return /^[a-z0-9._-]{3,30}$/.test(u) ? u : null;
}

export function passwordProblem(pw: string) {
  if (pw.length < 8) return "Şifre en az 8 karakter olmalı.";
  if (pw.length > 128) return "Şifre en çok 128 karakter olabilir.";
  if (!/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(pw) || !/\d/.test(pw)) return "Şifrede en az bir harf ve bir rakam olmalı.";
  return null;
}

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function checkPassword(pw: string, stored: string) {
  const [kind, saltB64, keyB64] = stored.split("$");
  if (kind !== "scrypt" || !saltB64 || !keyB64) return false;
  const want = Buffer.from(keyB64, "base64");
  const got = await scrypt(pw, Buffer.from(saltB64, "base64"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function loadPanelUsers(): Promise<PanelUser[]> {
  try {
    const row = await prisma.syncState.findUnique({ where: { key: PANEL_USERS_KEY } });
    const list = (row?.data as { users?: PanelUser[] } | null)?.users;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function savePanelUsers(users: PanelUser[]) {
  await prisma.syncState.upsert({
    where: { key: PANEL_USERS_KEY },
    create: { key: PANEL_USERS_KEY, data: { users } as object },
    update: { data: { users } as object },
  });
}

/**
 * Listeyi satır kilidiyle oku-değiştir-yaz: aynı anda iki yazma (ör. kişi giriş yaparken yönetici "Girişi kapat"a basması) birbirinin
 * değişikliğini ezmesin (30.11: giriş bütün listeyi yeniden yazdığı için kapatılan kişi yeniden açık kalabiliyordu). `fn` listeyi
 * yerinde değiştirir; dönen değer aynen döner. İçinde yönlendirme (redirect) yapılmaz: hata fırlarsa değişiklik geri alınır.
 */
export async function updatePanelUsers<R>(fn: (users: PanelUser[]) => R | Promise<R>): Promise<R> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`INSERT INTO "SyncState" ("key", "data", "updatedAt") VALUES (${PANEL_USERS_KEY}, '{"users":[]}'::jsonb, NOW()) ON CONFLICT ("key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ data: unknown }[]>`SELECT "data" FROM "SyncState" WHERE "key" = ${PANEL_USERS_KEY} FOR UPDATE`;
      const list = (rows[0]?.data as { users?: PanelUser[] } | null)?.users;
      const users = Array.isArray(list) ? list : [];
      const result = await fn(users);
      await tx.syncState.update({ where: { key: PANEL_USERS_KEY }, data: { data: { users } as object } });
      return result;
    },
    { timeout: 15_000 }
  );
}

let dummyHash: Promise<string> | undefined;

/** Giriş: etkin kullanıcı ve doğru şifre → oturum bilgisi (son giriş zamanı kilitli yazılır; bu arada kapatıldıysa giriş olmaz) */
export async function authenticatePanelUser(username: string, password: string) {
  const u = cleanUsername(username);
  if (!u || !password) return null;
  const found = (await loadPanelUsers()).find((x) => x.user === u && x.active);
  // Kullanıcı yoksa da aynı süre şifre denenir: yanıt süresinden hangi kullanıcı adının var olduğu anlaşılmasın (1.12)
  if (!found) {
    await checkPassword(password, await (dummyHash ??= hashPassword(randomBytes(12).toString("hex"))));
    return null;
  }
  if (!(await checkPassword(password, found.hash))) return null;
  const hash = found.hash;
  return updatePanelUsers((users) => {
    const now = users.find((x) => x.user === u);
    // şifre denetimi sürerken silinmiş, kapatılmış ya da şifresi değişmişse oturum açılmaz
    if (!now || !now.active || now.hash !== hash) return null;
    now.lastLoginAt = new Date().toISOString();
    return { user: now.user, name: now.name || now.user, role: now.role };
  });
}

/**
 * Oturumdaki panel kullanıcısı hâlâ var, girişi açık ve rolü aynı mı. Çerez 8 saat geçerli olduğu için silinen ya da girişi
 * kapatılan kişi bu denetim olmadan oturum bitene kadar müşteri bilgilerini görmeye devam ediyordu (30.11 denetimi).
 * Veritabanına ulaşılamazsa true: geçici bir kesinti herkesi oturumdan atmasın (sayfalar zaten veri okuyamaz).
 */
export async function panelUserStillValid(user: string, role: PanelRole, issuedAt?: number) {
  let row;
  try {
    row = await prisma.syncState.findUnique({ where: { key: PANEL_USERS_KEY } });
  } catch {
    return true;
  }
  const list = (row?.data as { users?: PanelUser[] } | null)?.users;
  const u = Array.isArray(list) ? list.find((x) => x.user === user) : undefined;
  if (!u || !u.active || u.role !== role) return false;
  // hesap açılmadan (silinip aynı adla yeniden açıldıysa) ya da şifre değişmeden / giriş kapatılmadan önceki oturum geçersiz
  if (issuedAt !== undefined) {
    for (const t of [u.createdAt, u.sessionsFrom]) {
      const ms = t ? Date.parse(t) : NaN;
      if (Number.isFinite(ms) && issuedAt < ms) return false;
    }
  }
  return true;
}

/* ---------------- Davet bağlantısı: kişi şifresini kendisi belirler ---------------- */

export const INVITE_HOURS = 72;
/** Davet bağlantısı yöneticiye bir kez gösterilir: 10 dakikalık, yalnız Kullanıcılar sayfasına giden çerez */
export const INVITE_FLASH = "davet_baglanti";
const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

/** Yeni davet: düz bağlantı yalnız bir kez yöneticiye gösterilir, saklanan özettir */
export function newInvite(now = Date.now()) {
  const token = randomBytes(24).toString("base64url");
  return { token, invite: { h: sha256(token), exp: new Date(now + INVITE_HOURS * 3_600_000).toISOString() } };
}

export function inviteValid(u: Pick<PanelUser, "invite"> | undefined, token: string, now = Date.now()) {
  if (!u?.invite || !token || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return false;
  if (!(Date.parse(u.invite.exp) > now)) return false;
  const a = Buffer.from(sha256(token), "hex");
  const b = Buffer.from(u.invite.h, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Davet bağlantısıyla şifre belirleme: bağlantı kullanılınca geçersiz olur */
export async function setPasswordByInvite(username: string, token: string, pw: string, pw2: string): Promise<{ ok: true; user: string } | { ok: false; error: string }> {
  const u = cleanUsername(username);
  const users = await loadPanelUsers();
  const found = users.find((x) => x.user === u && x.active);
  if (!found || !inviteValid(found, token)) return { ok: false, error: "Bağlantı geçersiz ya da süresi dolmuş. Yöneticiden yeni bağlantı isteyin." };
  const problem = passwordProblem(pw);
  if (problem) return { ok: false, error: problem };
  if (pw !== pw2) return { ok: false, error: "Şifreler aynı değil." };
  const hash = await hashPassword(pw);
  // tek kullanımlık: bağlantı kilit altında yeniden denetlenir (aynı bağlantı iki kez kullanılamaz, bu arada kapatılan kişi şifre koyamaz)
  const ok = await updatePanelUsers((list) => {
    const now = list.find((x) => x.user === u && x.active);
    if (!now || !inviteValid(now, token)) return false;
    now.hash = hash;
    delete now.invite;
    now.sessionsFrom = new Date().toISOString(); // eski şifreyle açılmış oturumlar düşer
    return true;
  });
  if (!ok) return { ok: false, error: "Bağlantı geçersiz ya da süresi dolmuş. Yöneticiden yeni bağlantı isteyin." };
  return { ok: true, user: found.user };
}

/** Sabah özeti alacak panel kullanıcılarının e-postaları */
export async function panelUserEmails() {
  return (await loadPanelUsers()).filter((u) => u.active && u.email).map((u) => u.email!) as string[];
}

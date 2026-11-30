// lib/login-limit.ts
// Panel girişinde deneme sınırı (1.12.2026 denetimi): önceden tek koruma hatalı denemeden sonra 800 ms beklemeydi; aynı anda
// gönderilen istekler bunu aşıyordu. Hatalı denemeler 15 dakikalık pencerede sayılır: aynı adresten (IP) 10, aynı kullanıcı
// adına 20 hata olunca pencere bitene kadar giriş denenmez. Sayaçlar SyncState'te (IP özetlenerek, ham adres yazılmaz).
// Veritabanına ulaşılamazsa engel yok (geçici kesinti kimseyi panelden kilitlemesin); bekleme yine uygulanır.
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

export const LOGIN_WINDOW_MIN = 15;
export const LOGIN_LIMITS = { ip: 10, user: 20 } as const;
const PREFIX = "giris-hata:";

const short = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 22);
export const loginKeys = (ip: string, user: string) => ({
  ip: `${PREFIX}ip:${short(ip || "?")}`,
  user: `${PREFIX}kullanici:${short(user.trim().toLowerCase().slice(0, 64))}`,
});

/** İstemcinin adresi: Vercel x-real-ip ve x-forwarded-for'un ilk öğesini kendisi yazar */
export function clientIp(headers: Headers) {
  return (headers.get("x-real-ip") || headers.get("x-forwarded-for")?.split(",")[0] || "").trim() || "?";
}

/** Sınır aşıldıysa true */
export async function loginBlocked(ip: string, user: string) {
  const k = loginKeys(ip, user);
  const rows = await prisma.$queryRaw<{ key: string; n: number }[]>`
    SELECT "key", COALESCE(("data"->>'n')::int, 0) AS n FROM "SyncState"
    WHERE "key" IN (${k.ip}, ${k.user}) AND "updatedAt" > NOW() - INTERVAL '15 minutes'`;
  const n = (key: string) => Number(rows.find((r) => r.key === key)?.n ?? 0);
  return n(k.ip) >= LOGIN_LIMITS.ip || (!!user.trim() && n(k.user) >= LOGIN_LIMITS.user);
}

/** Hatalı denemeyi sayar (pencere dolduysa sayaç 1'den yeniden başlar); bir günden eski sayaçlar silinir */
export async function recordLoginFailure(ip: string, user: string) {
  const k = loginKeys(ip, user);
  for (const key of user.trim() ? [k.ip, k.user] : [k.ip]) {
    await prisma.$executeRaw`
      INSERT INTO "SyncState" ("key", "data", "updatedAt") VALUES (${key}, '{"n":1}'::jsonb, NOW())
      ON CONFLICT ("key") DO UPDATE SET
        "data" = CASE WHEN "SyncState"."updatedAt" <= NOW() - INTERVAL '15 minutes' THEN '{"n":1}'::jsonb
                 ELSE jsonb_build_object('n', COALESCE(("SyncState"."data"->>'n')::int, 0) + 1) END,
        "updatedAt" = CASE WHEN "SyncState"."updatedAt" <= NOW() - INTERVAL '15 minutes' THEN NOW()
                      ELSE "SyncState"."updatedAt" END`;
  }
  await prisma.$executeRaw`DELETE FROM "SyncState" WHERE "key" LIKE ${PREFIX + "%"} AND "updatedAt" < NOW() - INTERVAL '1 day'`;
}

/** Başarılı girişte o kullanıcı adının sayacı sıfırlanır (adres sayacı pencere sonunda kendiliğinden düşer) */
export async function clearLoginFailures(user: string) {
  await prisma.syncState.deleteMany({ where: { key: loginKeys("", user).user } });
}

// 1.12.2026 denetimi (2. tur): giriş deneme sınırı, çeviri kuyruğu kilidi, zamanlanmış görev yetkisi, ölçümde proje adı.
const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadTypeScript } = require("./helpers/load-typescript.cjs");

const ENV = { NODE_ENV: "production", ADMIN_USER: "test-admin", ADMIN_PASSWORD: "test-password-not-a-real-credential", ADMIN_SESSION_SECRET: "local-test-session-secret", DATABASE_URL: "postgres://yerel" };
// 800 ms bekleme hemen geçer; veritabanı için 2 sn zaman aşımı hiç dolmaz (sınır denetimi sonucu belirlesin)
const noWait = { setTimeout: (fn, ms) => { if (ms !== 2000) fn(); return 0; }, btoa, atob };

function fakeLimit(blocked = false) {
  const calls = { blocked: [], failed: [], cleared: [] };
  return {
    calls,
    mod: {
      clientIp: (h) => h.get("x-real-ip") || "?",
      loginBlocked: async (ip, user) => { calls.blocked.push([ip, user]); return blocked; },
      recordLoginFailure: async (ip, user) => { calls.failed.push([ip, user]); },
      clearLoginFailures: async (user) => { calls.cleared.push(user); },
    },
  };
}

const login = (fields) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new NextRequest("https://local.test/api/admin-login", { method: "POST", body: form, headers: { "x-real-ip": "203.0.113.7" } });
};

test("login: over the limit no password is checked, even a correct one; the page says to wait", async () => {
  const lim = fakeLimit(true);
  const { POST } = loadTypeScript("app/api/admin-login/route.ts", { env: ENV, globals: noWait, mocks: { "../../../lib/login-limit": lim.mod } });
  const res = await POST(login({ username: ENV.ADMIN_USER, password: ENV.ADMIN_PASSWORD, next: "/admin/leads" }));
  assert.equal(res.status, 303);
  assert.equal(res.cookies.get("admin_session"), undefined);
  const to = new URL(res.headers.get("location"));
  assert.equal(to.pathname, "/admin/login");
  assert.equal(to.searchParams.get("error"), "cok");
  assert.equal(to.searchParams.get("next"), "/admin/leads");
  assert.deepEqual(lim.calls.blocked, [["203.0.113.7", ENV.ADMIN_USER]]);
});

test("login: a wrong password is counted for the address and the user name; a correct one clears the user counter", async () => {
  const lim = fakeLimit(false);
  const { POST } = loadTypeScript("app/api/admin-login/route.ts", {
    env: ENV,
    globals: noWait,
    mocks: { "../../../lib/login-limit": lim.mod, "../../../lib/panel-users": { authenticatePanelUser: async () => null } },
  });
  const bad = await POST(login({ username: "talha", password: "yanlis123" }));
  assert.equal(new URL(bad.headers.get("location")).searchParams.get("error"), "1");
  assert.deepEqual(lim.calls.failed, [["203.0.113.7", "talha"]]);
  const ok = await POST(login({ username: ENV.ADMIN_USER, password: ENV.ADMIN_PASSWORD }));
  assert.ok(ok.cookies.get("admin_session"));
  assert.deepEqual(lim.calls.cleared, [ENV.ADMIN_USER]);
});

test("login: if the limit check fails (database down) the login still works", async () => {
  const lim = fakeLimit(false);
  lim.mod.loginBlocked = async () => { throw new Error("db down"); };
  lim.mod.clearLoginFailures = async () => { throw new Error("db down"); };
  const { POST } = loadTypeScript("app/api/admin-login/route.ts", { env: ENV, globals: noWait, mocks: { "../../../lib/login-limit": lim.mod } });
  const res = await POST(login({ username: ENV.ADMIN_USER, password: ENV.ADMIN_PASSWORD }));
  assert.ok(res.cookies.get("admin_session"));
});

test("login limit keys: IP is stored hashed, user name case-insensitive", () => {
  const l = loadTypeScript("lib/login-limit.ts", { mocks: { "@/lib/prisma": { prisma: {} } } });
  const a = l.loginKeys("203.0.113.7", "Talha");
  assert.equal(a.user, l.loginKeys("x", " talha ").user);
  assert.ok(!a.ip.includes("203.0.113.7"));
  assert.notEqual(a.ip, l.loginKeys("203.0.113.8", "Talha").ip);
  assert.equal(l.clientIp(new Headers({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" })), "198.51.100.1");
});

test("panel login: an unknown user name still costs one password check (response time does not reveal user names)", async () => {
  let checks = 0;
  const state = { users: [] };
  const prisma = {
    syncState: { findUnique: async () => ({ data: state }) },
  };
  const pu = loadTypeScript("lib/panel-users.ts", { globals: { Buffer }, mocks: { "@/lib/prisma": { prisma } } });
  const realScrypt = require("node:crypto").scrypt;
  const counting = loadTypeScript("lib/panel-users.ts", {
    globals: { Buffer },
    mocks: {
      "@/lib/prisma": { prisma },
      "node:crypto": { ...require("node:crypto"), scrypt: (...a) => { checks++; return realScrypt(...a); } },
    },
  });
  assert.equal(await counting.authenticatePanelUser("yok-boyle", "Deneme123"), null);
  // ilk çağrı: örnek özet üretimi + karşılaştırma; ikinci çağrı yalnız karşılaştırma
  const first = checks;
  assert.ok(first >= 1);
  assert.equal(await counting.authenticatePanelUser("yok-boyle", "Deneme123"), null);
  assert.equal(checks - first, 1);
  assert.ok(pu);
});

test("translation queue: while another run holds the lock nothing is translated and the panel is told", async () => {
  let translated = 0;
  const queue = { jobs: [{ kind: "item", collection: "haber", key: "x", fields: ["h"], tries: 0 }] };
  const q = loadTypeScript("lib/content/translate-jobs.ts", {
    mocks: {
      "next/cache": { revalidatePath: () => {} },
      "@/lib/prisma": { prisma: { syncState: { findUnique: async () => ({ data: queue }), upsert: async () => {} } } },
      "@/lib/sync-lock": { acquireSyncLock: async () => false, releaseSyncLock: async () => { throw new Error("tutmayan kilit bırakılmaz"); } },
      "./translate": { AUTO_TRANSLATOR: "otomatik çeviri", TARGET_LOCALES: ["en"], isTranslatable: () => true, translationConfigured: () => true, translateFromTurkish: async () => { translated++; return { ok: true, out: {} }; } },
      "./scopes": { SCOPES: {}, isScopeKey: () => false },
      "./admin": { COLLECTIONS: {}, isCollectionKey: () => true, allRoutes: () => [], sectionFields: async () => [] },
    },
  });
  const r = await q.processTranslationQueue(1000);
  assert.equal(r.busy, true);
  assert.equal(r.left, 1);
  assert.equal(translated, 0);
});

test("cron routes: without CRON_SECRET in production a spoofed vercel-cron user agent is rejected; local development still works", async () => {
  const req = () => new NextRequest("https://local.test/api/cron/yedek", { headers: { "user-agent": "vercel-cron/1.0" } });
  const off = () => false;
  const stubs = {
    "@/lib/prisma": { prisma: {} },
    "@/lib/content/translate": { translationConfigured: off },
    "@/lib/content/translate-jobs": { processTranslationQueue: async () => ({ done: 0, left: 0, failed: 0 }) },
    "@/lib/clarity": { clarityConfigured: off, cyprusDay: () => "2026-12-01" },
    "@/lib/clarity-sync": { syncClarity: async () => ({ saved: [], errors: [] }) },
    "@/lib/sync-lock": { acquireSyncLock: async () => true, releaseSyncLock: async () => {} },
    "@/lib/meta-leads": { metaLeadsConfigured: off, syncMetaLeads: async () => ({}) },
    "@/lib/meta-messages": { syncMetaMessages: async () => ({}), loadLiveMsgState: async () => ({}) },
    "@/lib/lead-followup": { cyprusDayKey: () => "2026-12-01" },
    "@/lib/morning-digest": {},
    "@/lib/panel-users": { loadPanelUsers: async () => [] },
    "@/lib/lead-backup": { sendLeadBackup: async () => null },
  };
  for (const name of ["yedek", "sabah-ozeti", "clarity", "ceviri", "meta-leads", "meta-mesaj"]) {
    const prod = loadTypeScript(`app/api/cron/${name}/route.ts`, { env: { NODE_ENV: "production" }, mocks: stubs });
    assert.equal((await prod.GET(req())).status, 401, name);
  }
  const dev = loadTypeScript("app/api/cron/ceviri/route.ts", { env: { NODE_ENV: "development" }, mocks: stubs });
  assert.equal((await dev.GET(req())).status, 200); // yapılandırma yok → atlandı
  const secret = loadTypeScript("app/api/cron/ceviri/route.ts", { env: { NODE_ENV: "production", CRON_SECRET: "s3" }, mocks: stubs });
  assert.equal((await secret.GET(new NextRequest("https://local.test/api/cron/ceviri", { headers: { authorization: "Bearer s3" } }))).status, 200);
});

test("lead event: project is always the short name (home form sends the display name)", () => {
  const s = loadTypeScript("lib/lead-submit.ts", { mocks: { "./analytics": { PROJECTS: { "lagoon-verde": "Lagoon Verde", perla: "La Joya Perla", "perla-ii": "La Joya Perla II" }, localeFromPath: () => "tr", readConsent: () => null, setEnhancedConversionData: () => {}, track: () => {} }, "./attribution": { getAttribution: () => ({}) } } });
  assert.equal(s.projectSlugOf("Lagoon Verde"), "lagoon-verde");
  assert.equal(s.projectSlugOf("lagoon-verde"), "lagoon-verde");
  assert.equal(s.projectSlugOf("La Joya Perla II"), "perla-ii");
  assert.equal(s.projectSlugOf("Mariachi Beach Club"), "Mariachi Beach Club");
  assert.equal(s.projectSlugOf(""), undefined);
});

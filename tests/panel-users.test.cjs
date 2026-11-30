const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadTypeScript } = require("./helpers/load-typescript.cjs");

const J = (v) => JSON.parse(JSON.stringify(v));
const NOW = 1_800_000_000_000;
const ENV = { NODE_ENV: "production", ADMIN_USER: "test-admin", ADMIN_PASSWORD: "test-password-not-a-real-credential", ADMIN_SESSION_SECRET: "local-test-session-secret" };
class TestDate extends Date {
  static now() { return NOW; }
}
const globals = { Date: TestDate, btoa, atob };

test("panel user sessions carry name and role inside the signature; the old owner token still works", async () => {
  const s = loadTypeScript("lib/admin-session.ts", { env: ENV, globals });
  const token = await s.createAdminSession({ user: "talha", name: "Talha Uygur", role: "satis" });
  assert.deepEqual(J(await s.readAdminSession(token)), { user: "talha", name: "Talha Uygur", role: "satis" });
  assert.equal(await s.verifyAdminSession(token), true);
  // rolü yöneticiye çevirmek imzayı bozar
  assert.equal(await s.readAdminSession(token.replace(".satis.", ".admin.")), null);
  // ad değiştirilemez
  const parts = token.split(".");
  parts[2] = Buffer.from("Başkası").toString("base64url");
  assert.equal(await s.readAdminSession(parts.join(".")), null);
  // ana yönetici eski biçimle yönetici
  const owner = await s.createAdminSession();
  assert.deepEqual(J(await s.readAdminSession(owner)), { user: "test-admin", name: "test-admin", role: "admin" });
  // süresi dolan oturum geçersiz
  const late = loadTypeScript("lib/admin-session.ts", { env: ENV, globals: { ...globals, Date: class extends Date { static now() { return NOW + 9 * 3600_000; } } } });
  assert.equal(await late.readAdminSession(token), null);
  // satış rolü yalnız satış sayfaları
  assert.equal(s.roleAllows("satis", "/admin/leads"), true);
  assert.equal(s.roleAllows("satis", "/admin/leads/12/duzenle"), true);
  assert.equal(s.roleAllows("satis", "/admin/bugun"), true);
  assert.equal(s.roleAllows("satis", "/admin/icerik"), false);
  assert.equal(s.roleAllows("satis", "/admin/kullanicilar"), false);
  assert.equal(s.roleAllows("satis", "/admin/performans"), false);
  assert.equal(s.roleAllows("satis", "/admin/leadsx"), false);
  assert.equal(s.roleAllows("admin", "/admin/kullanicilar"), true);
});

test("middleware sends a sales user away from admin-only pages (server actions there too)", async () => {
  const s = loadTypeScript("lib/admin-session.ts", { env: ENV, globals });
  const token = await s.createAdminSession({ user: "talha", name: "Talha", role: "satis" });
  const { middleware } = loadTypeScript("middleware.ts", { env: ENV, globals });
  const headers = { cookie: `admin_session=${token}` };
  const blocked = await middleware(new NextRequest("https://local.test/admin/icerik/sayfa/anasayfa", { headers }));
  assert.equal(blocked.headers.get("location"), "https://local.test/admin/bugun");
  const post = await middleware(new NextRequest("https://local.test/admin/kullanicilar", { method: "POST", headers }));
  assert.equal(post.headers.get("location"), "https://local.test/admin/bugun");
  const ok = await middleware(new NextRequest("https://local.test/admin/leads?id=5", { headers }));
  assert.equal(ok.headers.get("x-middleware-next"), "1");
});

function fakeUsersPrisma() {
  let data = null;
  return {
    get data() { return data; },
    prisma: {
      syncState: {
        findUnique: async () => (data ? { key: "panel-users", data } : null),
        upsert: async ({ create }) => { data = J(create.data); return {}; },
      },
      // updatePanelUsers: satır kilidiyle oku-değiştir-yaz (kopya üzerinde değişir, update ile yazılır)
      $transaction: async (fn) =>
        fn({
          $executeRaw: async () => { if (!data) data = { users: [] }; return 1; },
          $queryRaw: async () => (data ? [{ data: J(data) }] : []),
          syncState: { update: async ({ data: d }) => { data = J(d.data); return {}; } },
        }),
    },
  };
}

test("panel users: names, password rules, scrypt hash and login", async () => {
  const db = fakeUsersPrisma();
  const u = loadTypeScript("lib/panel-users.ts", { globals: { Buffer }, mocks: { "@/lib/prisma": { prisma: db.prisma } } });
  assert.equal(u.cleanUsername(" Talha "), "talha");
  assert.equal(u.cleanUsername("Şükrü.Öz"), "sukru.oz");
  assert.equal(u.cleanUsername("ab"), null);
  assert.equal(u.cleanUsername("a b c"), null);
  assert.match(u.passwordProblem("kisa1"), /en az 8/);
  assert.match(u.passwordProblem("sadeceharf"), /harf ve bir rakam/);
  assert.equal(u.passwordProblem("Deneme123"), null);
  const hash = await u.hashPassword("Deneme123");
  assert.match(hash, /^scrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.doesNotMatch(hash, /Deneme123/);
  assert.equal(await u.checkPassword("Deneme123", hash), true);
  assert.equal(await u.checkPassword("deneme123", hash), false);
  await u.savePanelUsers([
    { user: "talha", name: "Talha", role: "satis", email: "t@example.com", active: true, hash, createdAt: "2026-11-27T00:00:00Z" },
    { user: "eski", name: "Eski", role: "satis", active: false, hash, createdAt: "2026-11-27T00:00:00Z" },
  ]);
  assert.deepEqual(J(await u.authenticatePanelUser("Talha", "Deneme123")), { user: "talha", name: "Talha", role: "satis" });
  assert.equal(await u.authenticatePanelUser("talha", "yanlis123"), null);
  assert.equal(await u.authenticatePanelUser("eski", "Deneme123"), null); // girişi kapalı
  assert.ok(db.data.users[0].lastLoginAt);
  assert.deepEqual(J(await u.panelUserEmails()), ["t@example.com"]);
});

test("login accepts a panel user when the database is configured and signs a sales session", async () => {
  const db = fakeUsersPrisma();
  const pu = loadTypeScript("lib/panel-users.ts", { globals: { Buffer }, mocks: { "@/lib/prisma": { prisma: db.prisma } } });
  await pu.savePanelUsers([{ user: "talha", name: "Talha", role: "satis", active: true, hash: await pu.hashPassword("Deneme123"), createdAt: "x" }]);
  const env = { ...ENV, DATABASE_URL: "postgres://yerel" };
  const { POST } = loadTypeScript("app/api/admin-login/route.ts", { env, globals, mocks: { "../../../lib/panel-users": pu } });
  const form = new FormData();
  form.set("username", "talha");
  form.set("password", "Deneme123");
  form.set("next", "/admin/leads");
  const res = await POST(new NextRequest("https://local.test/api/admin-login", { method: "POST", body: form }));
  assert.equal(res.status, 303);
  const s = loadTypeScript("lib/admin-session.ts", { env, globals });
  assert.deepEqual(J(await s.readAdminSession(res.cookies.get("admin_session").value)), { user: "talha", name: "Talha", role: "satis" });
});

test("responder score: time counts only in working hours; off-hours messages by next working day 10:00; own-time replies earn a bonus", () => {
  const r = loadTypeScript("lib/responder-score.ts");
  const H = 3600_000;
  const MIN = 60_000;
  // Kasım 2026 Kıbrıs = UTC+2; 26.11 Perşembe, 27.11 Cuma
  const at = (iso) => new Date(iso).getTime();
  const now = at("2026-11-27T12:00:00Z"); // Cuma 14:00
  assert.equal(r.speedPoints(4 * MIN), 40);
  assert.ok(Math.abs(r.speedPoints(15 * MIN) - 35.44) < 0.01);
  assert.equal(r.WEIGHTS.hiz + r.WEIGHTS.saat + r.WEIGHTS.sabah + r.WEIGHTS.cevapsiz, 100);
  // mesai: hafta içi 08:30–17:30, Cumartesi 08:30–13:00, Pazar yok
  assert.equal(r.isWorkTime(at("2026-11-26T06:00:00Z")), false); // Per 08:00
  assert.equal(r.isWorkTime(at("2026-11-26T06:30:00Z")), true); // Per 08:30
  assert.equal(r.isWorkTime(at("2026-11-28T10:00:00Z")), true); // Cmt 12:00
  assert.equal(r.isWorkTime(at("2026-11-28T11:30:00Z")), false); // Cmt 13:30
  assert.equal(r.isWorkTime(at("2026-11-29T08:00:00Z")), false); // Pazar 10:00
  assert.equal(r.workMs(at("2026-11-26T15:20:00Z"), at("2026-11-27T06:40:00Z")), 20 * MIN); // Per 17:20 → Cuma 08:40
  assert.equal(r.workMs(at("2026-11-27T15:00:00Z"), at("2026-11-30T07:00:00Z")), 330 * MIN); // Cuma 17:00 → Pzt 09:00
  const convs = {
    a: { t: 0, f: at("2026-11-26T08:00:00Z"), r: 4 * MIN, l: 1 }, // Per 10:00
    b: { t: 0, f: at("2026-11-26T09:00:00Z"), r: 10 * MIN, l: 2 },
    c: { t: 0, f: at("2026-11-26T10:00:00Z"), r: 2 * H, l: 3 },
    g: { t: 0, f: at("2026-11-26T15:20:00Z"), r: 920 * MIN, l: 7 }, // 17:20 → ertesi 08:40: mesai süresi 20 dk
    d: { t: 0, f: at("2026-11-26T23:00:00Z"), r: 8 * H, l: 4 }, // Cuma 01:00, 09:00'da yanıt: zamanında
    e: { t: 0, f: at("2026-11-27T00:00:00Z"), r: 10 * H, l: 5 }, // Cuma 02:00, 12:00'de yanıt: geç
    h: { t: 0, f: at("2026-11-26T18:00:00Z"), r: 30 * MIN, l: 8 }, // Per 20:00, 20:30'da kendi zamanında yanıt
    f: { t: 0, f: at("2026-11-26T12:00:00Z"), r: null, a: null, l: 6 }, // hiç yanıt yok
    yeni: { t: 0, f: now - 10 * MIN, r: null }, // son 1 saat: puana girmez
  };
  const res = J(r.responderScore(convs, now, 30));
  assert.equal(res.stats.conversations, 8);
  assert.equal(res.stats.offHours, 3);
  assert.equal(res.stats.ownTimeReplies, 1);
  assert.equal(res.stats.workMedian, 15 * MIN); // 4, 10, 20, 120 dk
  const p = Object.fromEntries(res.parts.map((x) => [x.key, x.points]));
  assert.deepEqual(Object.keys(p), ["hiz", "saat", "sabah", "cevapsiz", "katki"]); // numara alma yok
  assert.equal(p.hiz, 35.4); // 15 dk
  assert.equal(p.saat, 15); // mesaide gelen 5 sohbetin 3'ü 1 mesai saati içinde
  assert.equal(p.sabah, 13.3); // mesai dışı gelen 3 sohbetin 2'si ertesi iş günü 10:00'a kadar
  assert.equal(p.cevapsiz, 13.1); // 8'de 1 hiç yanıtsız
  assert.equal(p.katki, 2); // mesai dışında bekleyen 5 sohbetin 1'ine kendi zamanında cevap
  assert.equal(res.score, 79);
  assert.equal(res.grade.label, "Çok iyi");
  assert.match(res.parts[0].value, /^medyan 15 dk$/);
  const tr = J(r.weeklyTrend(convs, now, 2));
  assert.equal(tr.length, 2);
  assert.equal(tr[1].count, 8); // son 1 saatteki sohbet sayılmaz
  assert.equal(tr[1].withinHour, 0.6);
  assert.equal(tr[1].median, 15 * MIN);
  // toplam 100'ü geçmez
  const best = { x: { t: 0, f: at("2026-11-26T08:00:00Z"), r: MIN, l: 1 }, y: { t: 0, f: at("2026-11-26T19:00:00Z"), r: MIN, l: 2 } };
  assert.equal(r.responderScore(best, now, 30).score, 100);
});

test("morning waiting-messages mail lists night chats first with the customer's last message and a reply link", () => {
  const d = loadTypeScript("lib/morning-digest.ts", { env: { MSG_RESPONDER_EMAIL: "Talha@Example.com, bozuk", LEAD_EMAIL_TO: "info@dndcyprus.com" } });
  const now = new Date("2026-11-28T07:00:00Z"); // 09:00 Kıbrıs
  const lead = (id, name, o = {}) => ({ id, name, createdAt: now, phone: null, email: "", project: "NeoCity", source: "facebook / mesaj", form: "meta-mesaj", status: "yeni", statusAt: null, assignee: null, followUpAt: null, subject: "Messenger mesajı", ...o });
  const leads = [lead(1, "Gece Yazan"), lead(2, "Dün Yazan"), lead(3, "Cevaplanan")];
  const state = {
    pageId: "104484445978084",
    convs: {
      a: { l: 1, t: 1, c: "m", w: now.getTime() - 5 * 3600_000, x: "Fiyat <b>alabilir</b> miyim?", u: "/104484445978084/inbox/123/?section=messages" },
      b: { l: 2, t: 1, c: "i", w: now.getTime() - 20 * 3600_000 },
      c: { l: 3, t: 1, c: "m", w: null, a: now.getTime() - 3600_000 },
    },
  };
  const items = d.waitingMessages(leads, state, now);
  assert.deepEqual(J(items.map((i) => [i.lead.name, i.night])), [["Dün Yazan", false], ["Gece Yazan", true]]);
  assert.equal(d.waitingSubject(items), "Cevap bekleyen 2 mesaj · 1 tanesi gece geldi");
  const html = d.waitingHtml(items, now);
  assert.ok(html.indexOf("GECE GELENLER") < html.indexOf("DAHA ÖNCEDEN BEKLEYENLER"));
  assert.match(html, /Fiyat &lt;b&gt;alabilir&lt;\/b&gt; miyim\?/);
  assert.match(html, /https:\/\/business\.facebook\.com\/104484445978084\/inbox\/123\//);
  assert.match(html, /inbox\/instagram_direct/);
  assert.match(html, /Günaydın Talha/);
  assert.deepEqual(J(d.responderEmails()), ["talha@example.com"]);
  assert.deepEqual(J(d.digestRecipients(["T@example.com", "netice@example.com"])), ["info@dndcyprus.com", "talha@example.com", "t@example.com", "netice@example.com"]);
});

test("invite link: the person sets their own password once; expired, reused or wrong links fail", async () => {
  const db = fakeUsersPrisma();
  const u = loadTypeScript("lib/panel-users.ts", { globals: { Buffer }, mocks: { "@/lib/prisma": { prisma: db.prisma } } });
  const inv = u.newInvite(Date.now());
  assert.match(inv.token, /^[A-Za-z0-9_-]{32}$/);
  assert.doesNotMatch(JSON.stringify(inv.invite), new RegExp(inv.token)); // yalnız özet saklanır
  await u.savePanelUsers([{ user: "talha", name: "Talha", role: "satis", active: true, hash: "", invite: inv.invite, createdAt: "x" }]);
  // şifresi olmayan kişi giriş yapamaz
  assert.equal(await u.authenticatePanelUser("talha", ""), null);
  assert.equal(u.inviteValid({ invite: inv.invite }, inv.token), true);
  assert.equal(u.inviteValid({ invite: inv.invite }, inv.token.slice(0, -1) + (inv.token.endsWith("A") ? "B" : "A")), false);
  assert.equal(u.inviteValid({ invite: inv.invite }, inv.token, Date.now() + 73 * 3600_000), false); // 3 gün sonra
  assert.equal((await u.setPasswordByInvite("talha", inv.token, "kisa", "kisa")).ok, false);
  assert.equal((await u.setPasswordByInvite("talha", inv.token, "Deneme123", "Deneme124")).error, "Şifreler aynı değil.");
  assert.deepEqual(J(await u.setPasswordByInvite("Talha", inv.token, "Deneme123", "Deneme123")), { ok: true, user: "talha" });
  assert.equal(db.data.users[0].invite, undefined);
  assert.deepEqual(J(await u.authenticatePanelUser("talha", "Deneme123")), { user: "talha", name: "Talha", role: "satis" });
  // aynı bağlantı ikinci kez kullanılamaz
  assert.equal((await u.setPasswordByInvite("talha", inv.token, "Baska1234", "Baska1234")).ok, false);
});

test("the password link page opens without a session; other admin pages still require login", async () => {
  const { middleware } = loadTypeScript("middleware.ts", { env: ENV, globals });
  const open = await middleware(new NextRequest("https://local.test/admin/sifre?u=talha&t=x"));
  assert.equal(open.headers.get("x-middleware-next"), "1");
  const closed = await middleware(new NextRequest("https://local.test/admin/sifre/baska"));
  assert.equal(new URL(closed.headers.get("location")).pathname, "/admin/login");
});

test("invite e-mail carries the username and the one-time link, escaped", () => {
  const m = loadTypeScript("lib/invite-email.ts");
  const v = { name: "Talha <b>", user: "talha", email: "t@example.com", url: "https://www.dndcyprus.com/admin/sifre?u=talha&t=ABCDEFGHIJKLMNOPQRSTUVWX" };
  const html = m.inviteHtml(v);
  assert.match(html, /PANEL DAVETİ/);
  assert.match(html, /Merhaba Talha &lt;b&gt;,/);
  assert.match(html, /Kullanıcı adın: <b>talha<\/b>/);
  assert.match(html, /href="https:\/\/www\.dndcyprus\.com\/admin\/sifre\?u=talha&amp;t=ABCDEFGHIJKLMNOPQRSTUVWX"/);
  assert.equal(m.inviteSubject(v), "DND Cyprus yönetim paneline davetlisin");
  assert.equal(m.inviteSubject({ ...v, reset: true }), "DND Cyprus panel · şifre yenileme bağlantın");
  assert.match(m.inviteText(v), /talha&t=ABCDEFGHIJKLMNOPQRSTUVWX/);
});

test("deleted leads leave the statistics; conversations without a lead stay", () => {
  const v = loadTypeScript("lib/meta-msg-view.ts");
  const convs = { a: { l: 1, t: 1 }, b: { l: 2, t: 2 }, c: { t: 3 } };
  assert.deepEqual(Object.keys(v.withoutDeleted(convs, new Set([1]))), ["a", "c"]);
});

test("unanswered conversations behind the score count, newest first, conversations still within their reply window excluded", () => {
  const r = loadTypeScript("lib/responder-score.ts");
  const H = 3600_000;
  const now = Date.parse("2026-11-27T20:00:00Z");
  const convs = {
    a: { l: 1, t: 1, f: now - 2 * H, r: null, a: null, c: "m" },
    b: { l: 2, t: 1, f: now - 30 * H, r: null, a: null, c: "i" },
    c: { l: 3, t: 1, f: now - 3 * H, r: 60_000 },
    d: { l: 4, t: 1, f: now - 4 * H, r: null, a: now - H },
    e: { l: 5, t: 1, f: now - 10 * 60_000, r: null },
    f: { l: 6, t: 1, f: now - 9 * 24 * H, r: null },
  };
  const list = r.unansweredConvs(convs, now, 7);
  // now = Cuma 22:00 Kıbrıs: "a" Cuma 20:00'de (mesai dışı) geldi, son yanıt anı Cumartesi 10:00 → henüz yanıtsız sayılmaz (1.12)
  assert.deepEqual(JSON.parse(JSON.stringify(list.map((x) => x.id))), ["b"]);
  assert.equal(r.responderScore(convs, now, 7).stats.neverAnswered, list.length);
});

test("score balance: a few night messages in a short period lean on the responder's own 90-day level", () => {
  const r = loadTypeScript("lib/responder-score.ts");
  const H = 3600_000;
  const D = 24 * H;
  const now = Date.parse("2026-11-30T10:00:00Z");
  const night = (daysAgo) => Date.parse("2026-11-29T23:00:00Z") - daysAgo * D; // 01:00 Kıbrıs
  const convs = {};
  for (let i = 0; i < 20; i++) convs["eski" + i] = { l: i + 1, t: 1, f: night(20 + i), r: H, a: night(20 + i) + H };
  convs.yeni1 = { l: 100, t: 1, f: night(2), r: H, a: night(2) + H }; // 02:00 cevap: zamanında
  convs.yeni2 = { l: 101, t: 1, f: night(0), r: 9.5 * H, a: night(0) + 9.5 * H }; // Pzt 01:00 gelip 10:30'da cevap: geç
  const week = r.responderScore(convs, now, 7);
  const gece = week.parts.find((p) => p.key === "sabah");
  // ham: %50 → 10 puan; 90 gün: 21/22 → 19,09; denge: (2×10 + 10×19,09) / 12 ≈ 17,6
  assert.equal(gece.balanced, true);
  assert.ok(Math.abs(gece.points - 17.6) < 0.1, String(gece.points));
  const all = r.responderScore(convs, now, 90);
  assert.equal(all.parts.find((p) => p.key === "sabah").balanced, undefined);
});

test("30.11 audit: sessions opened before a password change, a closed login or a re-created account are no longer valid", async () => {
  const db = fakeUsersPrisma();
  const pu = loadTypeScript("lib/panel-users.ts", { globals: { Buffer }, mocks: { "@/lib/prisma": { prisma: db.prisma } } });
  const T = Date.parse("2026-11-30T10:00:00Z");
  await pu.savePanelUsers([{ user: "talha", name: "Talha", role: "satis", active: true, hash: "h", createdAt: new Date(T - 86_400_000).toISOString() }]);
  assert.equal(await pu.panelUserStillValid("talha", "satis", T), true);
  assert.equal(await pu.panelUserStillValid("talha", "admin", T), false); // rol değişti
  assert.equal(await pu.panelUserStillValid("ahmet", "satis", T), false); // silindi
  // şifre değişti / giriş kapatıldı: o andan önce açılan oturum düşer, sonra açılan geçer
  await pu.savePanelUsers([{ user: "talha", name: "Talha", role: "satis", active: true, hash: "h2", createdAt: new Date(T - 86_400_000).toISOString(), sessionsFrom: new Date(T).toISOString() }]);
  assert.equal(await pu.panelUserStillValid("talha", "satis", T - 1000), false);
  assert.equal(await pu.panelUserStillValid("talha", "satis", T + 1000), true);
  // silinip aynı adla yeniden açılan hesap: eski telefondaki oturum geçmez
  await pu.savePanelUsers([{ user: "talha", name: "Talha", role: "satis", active: true, hash: "", createdAt: new Date(T + 5000).toISOString() }]);
  assert.equal(await pu.panelUserStillValid("talha", "satis", T + 1000), false);
  // bozuk ya da eski kayıtta tarih yoksa yalnız açık/rol denetlenir
  await pu.savePanelUsers([{ user: "talha", name: "Talha", role: "satis", active: true, hash: "h", createdAt: "x" }]);
  assert.equal(await pu.panelUserStillValid("talha", "satis", T), true);
});

test("30.11 audit: logout keeps where the person was going (only inside /admin)", async () => {
  const { GET } = loadTypeScript("app/(default)/admin/logout/route.ts", { env: ENV, globals });
  const go = async (q) => new URL((await GET(new NextRequest(`https://local.test/admin/logout${q}`))).headers.get("location"));
  const a = await go("?next=%2Fadmin%2Fleads%3Fid%3D12");
  assert.equal(a.pathname, "/admin/login");
  assert.equal(a.searchParams.get("next"), "/admin/leads?id=12");
  assert.equal((await go("?next=https%3A%2F%2Fevil.example")).searchParams.get("next"), "/admin/bugun");
  assert.equal((await go("")).search, "");
});

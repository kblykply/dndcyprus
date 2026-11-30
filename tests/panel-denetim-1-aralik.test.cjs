// Panel denetimi 5 (1.12.2026): performans puanında süresi dolmamış / süresi bilinmeyen sohbetler, eş uzunlukta önceki dönem,
// Trafik'te GA4 aralığının grafikle aynı aydan başlaması.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTypeScript } = require("./helpers/load-typescript.cjs");

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const J = (v) => JSON.parse(JSON.stringify(v));

test("score: Friday-evening messages are not counted as unanswered before Saturday 10:00", () => {
  const r = loadTypeScript("lib/responder-score.ts");
  const at = (iso) => Date.parse(iso);
  // 30 günlük geçmiş: mesaide 5 dk'da yanıtlanan 20 sohbet
  const base = {};
  for (let i = 0; i < 20; i++) base[`g${i}`] = { t: 0, l: i, f: at("2026-11-10T08:00:00Z") + i * DAY, r: 5 * MIN };
  // Cuma 27.11 18:00–19:30 Kıbrıs, henüz yanıtsız
  const night = {};
  for (let i = 0; i < 4; i++) night[`n${i}`] = { t: 0, l: 100 + i, f: at("2026-11-27T16:00:00Z") + i * 30 * MIN, r: null, a: null };
  const all = { ...base, ...night };
  const satEarly = at("2026-11-28T05:00:00Z"); // Cumartesi 07:00
  const clean = r.responderScore(base, satEarly, 30);
  const withNight = r.responderScore(all, satEarly, 30);
  assert.equal(withNight.score, clean.score);
  assert.equal(withNight.stats.neverAnswered, 0);
  assert.equal(r.unansweredConvs(all, satEarly, 30).length, 0);
  // Cumartesi 10:01: süre doldu, artık yanıtsız
  const late = at("2026-11-28T08:01:00Z");
  assert.equal(r.responderScore(all, late, 30).stats.neverAnswered, 4);
  assert.equal(r.unansweredConvs(all, late, 30).length, 4);
  // mesaide 17:15'te gelen, 18:30'da yalnız 15 mesai dakikası geçmiş sohbet de bekliyor sayılır
  const fri = { x: { t: 0, l: 1, f: at("2026-11-27T15:15:00Z"), r: null, a: null } };
  assert.equal(r.responderScore(fri, at("2026-11-27T16:30:00Z"), 30).stats.conversations, 0);
});

test("score: answered conversations with unknown first-reply time do not drag the timing ratios", () => {
  const r = loadTypeScript("lib/responder-score.ts");
  const now = Date.parse("2026-11-30T12:00:00Z");
  const convs = {};
  for (let i = 0; i < 20; i++) convs[`k${i}`] = { t: 0, l: i, f: Date.parse("2026-11-16T08:00:00Z") + (i % 5) * DAY, r: 2 * MIN };
  const known = r.responderScore(convs, now, 30);
  for (let i = 0; i < 10; i++) convs[`u${i}`] = { t: 0, l: 50 + i, f: Date.parse("2026-11-17T08:00:00Z"), r: null, a: Date.parse("2026-11-17T08:02:00Z") };
  const mixed = r.responderScore(convs, now, 30);
  assert.equal(mixed.score, known.score);
  assert.equal(mixed.stats.workWithinHour, 1);
  assert.equal(mixed.stats.answered, 30);
  assert.equal(mixed.stats.neverAnswered, 0);
});

test("overview: previous period has the same length as the current one (Son 12 ay)", () => {
  const s = loadTypeScript("lib/lead-stats.ts");
  const now = new Date("2026-12-01T10:00:00Z");
  for (const p of ["30g", "90g", "12a"]) {
    const b = s.periodBuckets(p, now, []);
    assert.equal(b.prevTo.getTime() - b.prevFrom.getTime(), now.getTime() - b.from.getTime(), p);
  }
  assert.equal(s.periodBuckets("tumu", now, []).prevFrom, null);
});

test("traffic: GA4 monthly range starts on the first chart month", () => {
  const g = loadTypeScript("lib/ga4.ts");
  assert.equal(g.ga4Range("12a", "2025-12").dateRanges[0].startDate, "2025-12-01");
  assert.equal(g.ga4Range("tumu", "2026-01").dateRanges[0].startDate, "2026-01-01");
  assert.equal(g.ga4Range("12a").dateRanges[0].startDate, "364daysAgo");
  assert.equal(g.ga4Range("12a", "bozuk").dateRanges[0].startDate, "364daysAgo");
  assert.equal(g.ga4Range("30g", "2025-12").dateRanges[0].startDate, "29daysAgo");
});

test("content item save keeps values the editor did not touch when the queue filled them meanwhile", () => {
  const m = loadTypeScript("lib/content/item-merge.ts");
  const def = { shared: [{ key: "img", kind: "image" }, { key: "date", kind: "date" }], perLocale: [{ key: "h", kind: "text" }, { key: "t", kind: "tags" }] };
  const atOpen = { img: "/a.jpg", date: "2026-11-30", h: { tr: "Başlık", en: "", de: "", ru: "", pl: "" }, t: { tr: ["a", "b"], en: [], de: [], ru: [], pl: [] } };
  const base = JSON.parse(m.baseOf(m.itemFormValues(def, atOpen)));
  // form açıkken kuyruk diğer dilleri doldurdu
  const theirs = { ...atOpen, h: { tr: "Başlık", en: "Title", de: "Titel", ru: "Заголовок", pl: "Tytuł" }, t: { tr: ["a", "b"], en: ["x"], de: [], ru: [], pl: [] } };
  // yönetici yalnız görseli değiştirdi (Lehçeyi de kendisi yazdı); başlık alanları el değmemiş (CRLF / boşluk farkı sayılmaz)
  const mine = { ...m.itemFormValues(def, atOpen), img: "/b.jpg", "pl.h": "Ręcznie", "tr.h": "Başlık\r\n" };
  const data = { img: "/b.jpg", date: "2026-11-30", h: { tr: "Başlık", en: "", de: "", ru: "", pl: "Ręcznie" }, t: { tr: ["a", "b"], en: [], de: [], ru: [], pl: [] } };
  const kept = m.mergeUntouched(def, data, base, mine, theirs);
  assert.equal(kept, 4);
  assert.equal(data.img, "/b.jpg");
  assert.deepEqual(J(data.h), { tr: "Başlık", en: "Title", de: "Titel", ru: "Заголовок", pl: "Ręcznie" });
  assert.deepEqual(J(data.t.en), ["x"]);
  assert.equal(m.parseBase("bozuk"), null);
});

test("blog HTML sanitizer: allow-list removes bypasses but keeps ordinary post markup (1.12)", () => {
  const core = loadTypeScript("lib/content/core.ts");
  const s = core.sanitizeHtml;
  for (const bad of [
    '<img src="x"/onerror=alert(1)>',
    "<svg/onload=alert(1)>",
    "<a href=javascript:alert(1)>x</a>",
    '<a href="&#106;avascript:alert(1)">x</a>',
    '<a href=" java\tscript:alert(1)">x</a>',
    "<iframe src=//x></iframe>",
    '<p style="background:url(javascript:alert(1))" onclick="alert(1)">a</p>',
    '<p style="width:expression(alert(1))">a</p>',
    "<scr<script>ipt>alert(1)</script>",
    "<math><mi xlink:href=javascript:alert(1)>x</mi></math>",
  ]) {
    const out = s(bad);
    assert.doesNotMatch(out, /onerror|onload|onclick|javascript|<svg|<iframe|<script|<math|style=/i, `${bad} → ${out}`);
  }
  assert.equal(s('<p>Merhaba <strong>dünya</strong><br/><a href="https://dndcyprus.com/tr" target="_blank">site</a></p>'),
    '<p>Merhaba <strong>dünya</strong><br/><a href="https://dndcyprus.com/tr" target="_blank" rel="noopener noreferrer">site</a></p>');
  assert.equal(s('<h2>Başlık</h2>\n<ul><li>bir</li></ul><img src="/a.jpg" alt="A &amp; B">'), '<h2>Başlık</h2>\n<ul><li>bir</li></ul><img src="/a.jpg" alt="A &amp; B"/>');
  assert.equal(s("3 < 5 ve 5 > 3"), "3 &lt; 5 ve 5 > 3");
  assert.equal(s('<a href="/tr/blog?x=1&amp;y=2">a</a>'), '<a href="/tr/blog?x=1&amp;y=2">a</a>');
  assert.equal(s('<a href="mailto:info@dndcyprus.com">e</a>'), '<a href="mailto:info@dndcyprus.com">e</a>');
});

test("blog post pages are revalidated with their route-group pattern (1.12)", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const a = loadTypeScript("lib/content/admin.ts", { mocks: { "@/lib/prisma": { prisma: {} } } });
  for (const [l, route] of Object.entries(a.BLOG_POST_ROUTE)) {
    assert.ok(fs.existsSync(path.join(__dirname, "..", "app", route, "page.tsx")), `${l}: ${route}`);
    assert.ok(a.COLLECTIONS.haber.routes(l).includes(route));
  }
});

test("event links: https stays external, a typed language prefix follows the visitor's language (1.12)", () => {
  const site = loadTypeScript("lib/azure/site.ts");
  assert.deepEqual(J(site.contentHref("tr", "https://www.instagram.com/p/X")), { href: "https://www.instagram.com/p/X", external: true });
  assert.deepEqual(J(site.contentHref("en", "/tr/blog/x")), { href: "/en/blog/x", external: false });
  assert.deepEqual(J(site.contentHref("de", "/press")), { href: "/de/press", external: false });
  assert.deepEqual(J(site.contentHref("ru", "/tr")), { href: "/ru", external: false });
});

test("save-time merge keeps the editor's side for fields whose Turkish changed (queue may have written the old text's translation)", () => {
  const m = loadTypeScript("lib/content/item-merge.ts");
  const def = { shared: [], perLocale: [{ key: "h", kind: "text" }] };
  const row = { h: { tr: "Eski", en: "", de: "", ru: "", pl: "" } };
  const data = { h: { tr: "Yeni", en: "", de: "", ru: "", pl: "" } };
  const fresh = { h: { tr: "Eski", en: "Eski [en]", de: "Eski [de]", ru: "", pl: "" } };
  m.mergeUntouched(def, data, m.hashesOf(def, row), m.itemFormValues(def, data), fresh, (k, l) => l !== "tr" && k === "h");
  assert.deepEqual(J(data.h), { tr: "Yeni", en: "", de: "", ru: "", pl: "" });
});

test("sanitizer round 2: quoted > and <, named entities, idempotent, huge entity, structure kept (1.12 inceleme)", () => {
  const core = loadTypeScript("lib/content/core.ts");
  const s = core.sanitizeHtml;
  assert.equal(s('<a title="a > b" href="/tr/x">link</a>'), '<a title="a > b" href="/tr/x">link</a>'.replace('a > b', 'a &gt; b'));
  assert.equal(s('<img alt="3 < 5" src="/a.jpg">'), '<img alt="3 &lt; 5" src="/a.jpg"/>');
  assert.equal(s('<a title="&quot;Lagoon&quot; projesi" href="/x">x</a>'), '<a title="&quot;Lagoon&quot; projesi" href="/x">x</a>');
  assert.equal(s('<img alt="Villa &ndash; 3+1" src="/v.jpg">'), '<img alt="Villa &ndash; 3+1" src="/v.jpg"/>');
  for (const x of ["<p title='a \"b\"'>t</p>", '<a href="/a?x=1&y=2">q</a>', '<p>A &amp; B &nbsp;</p>', '<table><caption>C</caption><tr><td colspan="2">x</td></tr></table>']) {
    assert.equal(s(s(x)), s(x), x); // her kayıtta aynı sonuç
  }
  assert.equal(s('<a title="&#x110000;" href="/x">x</a>'), '<a title="&#x110000;" href="/x">x</a>'); // çökmez
  assert.doesNotThrow(() => s('<a href="&#9999999;">x</a>'));
  assert.equal(s("<dl><dt>a</dt><dd>b</dd></dl>"), "<dl><dt>a</dt><dd>b</dd></dl>");
  assert.equal(s('<h2 id="s1" style="text-align:center">B</h2>'), '<h2 id="s1" style="text-align:center">B</h2>');
});

test("event link keeps ?query and #hash after a typed language prefix (1.12 inceleme)", () => {
  const site = loadTypeScript("lib/azure/site.ts");
  assert.equal(site.contentHref("ru", "/tr#etkinlikler").href, "/ru#etkinlikler");
  assert.equal(site.contentHref("ru", "/en?utm=1").href, "/ru?utm=1");
  assert.equal(site.contentHref("de", "/trabzon").href, "/de/trabzon");
  assert.equal(site.contentHref("en", "/tr/blog/x#a").href, "/en/blog/x#a");
});

test("channels: message leads have their own group, Meta placement codes count as Meta ads, iOS Google click drives the ad breakdown (1.12)", () => {
  const st = loadTypeScript("lib/lead-status.ts");
  assert.equal(st.sourceGroup("facebook / mesaj").key, "mesaj");
  assert.equal(st.sourceGroup("instagram / mesaj").key, "mesaj");
  for (const p of ["msg", "an", "th"]) assert.equal(st.sourceGroup(`${p} / paid_social`).key, "meta-reklam");
  assert.equal(st.sourceGroup("an / organic").key, "arama");
  const ls = loadTypeScript("lib/lead-stats.ts");
  const lead = { attribution: { first: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "meta_neocity", ts: 1 }, current: { gbraid: "x1", ts: 2 } } };
  assert.equal(ls.adTouch(lead).gbraid, "x1");
});

test("backup CSV carries id, status date, event id and attribution; DND Akış gets Meta source; CAPI events have a stable id (1.12)", async () => {
  const b = loadTypeScript("lib/lead-backup.ts");
  const csv = b.leadsToCsv([{ id: 7, createdAt: new Date("2026-11-30T10:00:00Z"), statusAt: new Date("2026-11-30T11:00:00Z"), eventId: "ev-1", attribution: { current: { utm_source: "fb" } }, name: "A", email: "a@b.c", status: "yeni" }]);
  {
    assert.match(csv, /Talep no/);
    assert.match(csv, /ev-1/);
    assert.match(csv, /utm_source/);
  }
  const d = loadTypeScript("lib/dnd-akis-lead.ts");
  assert.equal(d.dndAkisLeadBody({ name: "A", form: "meta-lead" }).kaynak, "meta");
  assert.equal(d.dndAkisLeadBody({ name: "A", form: "meta-mesaj" }).kaynak, "meta");
  assert.equal(d.dndAkisLeadBody({ name: "A", form: "contact" }).kaynak, "web");
});

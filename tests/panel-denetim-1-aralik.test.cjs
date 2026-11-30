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

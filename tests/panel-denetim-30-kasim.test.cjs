// 30.11 panel denetimi: yaz/kış saati geçişinde günlük grafik, ortak "Numara vermedi" tanımı ve hızlı filtreler
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTypeScript } = require("./helpers/load-typescript.cjs");

test("daily chart buckets are real Cyprus calendar days even late in the evening after the clock change", () => {
  const st = loadTypeScript("lib/lead-stats.ts");
  // 30.11.2026 23:30 Kıbrıs (UTC+2) = 21:30 UTC; 25.10'da saat geri alındı
  const now = new Date(Date.UTC(2026, 10, 30, 21, 30));
  const b90 = st.periodBuckets("90g", now, []);
  const keys = b90.keys.map((k) => k.key);
  assert.equal(keys.length, 90);
  assert.equal(new Set(keys).size, 90, "bir gün iki kez görünmemeli");
  assert.equal(keys[0], "2026-09-02");
  assert.equal(keys[89], "2026-11-30");
  // pencere ilk günün Kıbrıs gece yarısından başlar (02.09 00:00 yaz saati = 01.09 21:00 UTC)
  assert.equal(b90.from.toISOString(), "2026-09-01T21:00:00.000Z");
  // Mart geçişinden hemen sonra gece 00:30: eksik gün yok
  const march = st.periodBuckets("30g", new Date(Date.UTC(2027, 2, 28, 21, 30)), []).keys.map((k) => k.key);
  assert.equal(new Set(march).size, 30);
  assert.equal(march[29], "2027-03-29");
  assert.equal(march[0], "2027-02-28");
});

test("'numara vermedi' leaves out sales-outside and negative leads everywhere", () => {
  const v = loadTypeScript("lib/meta-msg-view.ts");
  const base = { id: 1, form: "meta-mesaj", phone: null, email: "" };
  assert.equal(v.isNoNumberLead({ ...base, status: "yeni" }), true);
  assert.equal(v.isNoNumberLead({ ...base, status: "olumsuz" }), false);
  assert.equal(v.isNoNumberLead({ ...base, status: "satis_disi" }), false);
  assert.equal(v.isNoNumberLead({ ...base, status: "yeni", phone: "05338887766" }), false);
  assert.equal(v.isNoNumberLead({ ...base, status: "yeni", form: "iletisim" }), false);
});

test("quick filters (Excel and the list share them): follow-up due today, assignee, no number", () => {
  const q = loadTypeScript("lib/lead-view.ts");
  const now = new Date(Date.UTC(2026, 10, 30, 9, 0));
  const rows = [
    { id: 1, status: "yeni", form: "meta-mesaj", phone: null, email: "", assignee: "Talha", followUpAt: new Date(Date.UTC(2026, 10, 30, 8, 0)) },
    { id: 2, status: "arandi", form: "iletisim", phone: "0533", email: "a@b.c", assignee: null, followUpAt: null },
    { id: 3, status: "olumsuz", form: "meta-mesaj", phone: null, email: "", assignee: "Talha", followUpAt: null },
  ];
  const ids = (p) => q.quickFilter(rows, p, null, now).map((r) => r.id);
  assert.deepEqual(ids({}), [1, 2, 3]);
  assert.deepEqual(ids({ takip: "1" }), [1]);
  assert.deepEqual(ids({ sorumlu: "Talha" }), [1, 3]);
  assert.deepEqual(ids({ sorumlu: "-" }), [2]);
  assert.deepEqual(ids({ mesaj: "numarasiz" }), [1]);
  assert.deepEqual(ids({ mesaj: "cevap" }), []);
});

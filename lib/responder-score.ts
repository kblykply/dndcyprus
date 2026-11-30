// lib/responder-score.ts
// Mesaj yanıt performansı (27.11.2026): Messenger / Instagram mesajlarına yanıt veren kişinin (Talha) 100 üzerinden puanı.
// Yalnız kişinin elindeki ölçüler: numara alma çıkarıldı (müşteri numara verip vermemeye kendisi karar verir).
// 30.11 kullanıcı: "hangi insan 08–23 mesai yapıyor, mesai 17:30'da bitiyor, adam kendi zamanında bile cevap vermiş" →
// süreler yalnız MESAİ SAATİNDEN sayılır (hafta içi 08:30–17:30, Cumartesi 08:30–13:00, Pazar tatil). Mesai dışında gelen
// mesajlar "ertesi iş günü 10:00'a kadar yanıtlandı mı" diye ölçülür; mesai dışında verilen cevaplar artı puan getirir.
// Kaynak: mesaj senkronunun sohbet hafızası (f ilk müşteri mesajı, r ilk yanıt süresi, a ekibin son yanıtı).
// Saf hesap (testli); panelde Performans sayfası kullanır.
import type { ConvMemo } from "./meta-messages";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TZ = "Asia/Famagusta";

/* ---------------- Mesai saati ---------------- */

/** Mesai: hafta içi 08:30–17:30, Cumartesi 08:30–13:00 (yarım gün), Pazar yok (Kıbrıs saati) */
export const WORK_START = 8.5 * HOUR;
export const WORK_END = 17.5 * HOUR;
export const SAT_END = 13 * HOUR;
/** Mesai dışı gelen mesaj için son yanıt: ertesi iş günü 10:00 = mesai başından 90 mesai dakikası */
export const MORNING_GRACE = 10 * HOUR - WORK_START;
export const WORK_LABEL = "hafta içi 08:30–17:30, Cumartesi 08:30–13:00";

const FMT = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function cyprusClock(ts: number) {
  const p = Object.fromEntries(FMT.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { wd: String(p.weekday), sec: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) };
}

/** Kıbrıs saatiyle o günün 00:00'ı */
const localMidnight = (ts: number) => ts - cyprusClock(ts).sec * 1000 - (((ts % 1000) + 1000) % 1000);

/** Günün mesai aralığı (Pazar: yok) */
function workWindow(midnight: number): [number, number] | null {
  const wd = cyprusClock(midnight + 12 * HOUR).wd;
  if (wd === "Sun") return null;
  return [midnight + WORK_START, midnight + (wd === "Sat" ? SAT_END : WORK_END)];
}

/** Bu an mesai saatinde mi */
export function isWorkTime(ts: number) {
  const w = workWindow(localMidnight(ts));
  return !!w && ts >= w[0] && ts < w[1];
}

/** İki an arasında geçen MESAİ süresi (17:20'de gelip ertesi gün 08:40'ta yanıtlanan mesaj: 20 dk) */
export function workMs(from: number, to: number) {
  if (!(to > from)) return 0;
  let total = 0;
  let day = localMidnight(from);
  for (let i = 0; i < 400 && day < to; i++) {
    const w = workWindow(day);
    if (w) total += Math.max(0, Math.min(to, w[1]) - Math.max(from, w[0]));
    day = localMidnight(day + 36 * HOUR);
  }
  return total;
}

/* ---------------- Puan ---------------- */

export type ScorePart = {
  key: string;
  label: string;
  max: number;
  points: number;
  value: string;
  hint: string;
  noData?: boolean;
  /** bu bölümün dayandığı sohbet sayısı */
  n?: number;
  /** az sohbet: puan kişinin 90 günlük düzeyiyle dengelendi */
  balanced?: boolean;
  /** artı puan: toplamı 100'ün üstüne çıkarmaz */
  bonus?: boolean;
};

/**
 * Az sohbete karşı denge (30.11 kullanıcı: "mesaj sayısını cevaplayan etkileyemez, önemli olan onun performansı"): her bölümün
 * puanı, kişinin son 90 günlük aynı bölüm puanıyla BALANCE_K sohbet ağırlığında harmanlanır. Birkaç sohbetteki tek geç cevap
 * puanı sarsmasın; sohbet arttıkça dönemin kendi sonucu belirleyici olur. Sohbet yoksa bölüm 90 günlük düzeyden sayılır.
 */
export const BALANCE_K = 10;
export const BASE_DAYS = 90;

/** Puan ağırlıkları (toplam 100) + mesai dışı katkı için en çok BONUS_MAX artı puan (toplam yine 100'ü geçmez) */
export const WEIGHTS = { hiz: 40, saat: 25, sabah: 20, cevapsiz: 15 } as const;
export const BONUS_MAX = 10;
/** Haftalık grafikte gösterilen hedef: mesai içi medyan yanıt süresi */
export const TARGET_MS = 15 * MIN;

/** Medyan ilk yanıt süresi (mesai saatiyle) → hız oranı: 5 dk %100, 15 dk %89, 30 dk %77, 1 sa %63, 3 sa %40, 12 sa %11, 24 sa+ 0 */
const SPEED_RATIO: [number, number][] = [
  [5, 1],
  [15, 0.886],
  [30, 0.771],
  [60, 0.629],
  [180, 0.4],
  [720, 0.114],
  [1440, 0],
];

export function speedRatio(medianMs: number) {
  const m = Math.max(0, medianMs) / MIN;
  if (m <= SPEED_RATIO[0][0]) return SPEED_RATIO[0][1];
  for (let i = 1; i < SPEED_RATIO.length; i++) {
    const [m1, p1] = SPEED_RATIO[i];
    const [m0, p0] = SPEED_RATIO[i - 1];
    if (m <= m1) return p0 + ((Math.log(m) - Math.log(m0)) / (Math.log(m1) - Math.log(m0))) * (p1 - p0);
  }
  return 0;
}

/** Hız puanı (0–40) */
export const speedPoints = (medianMs: number) => speedRatio(medianMs) * WEIGHTS.hiz;

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export const durationText = (ms: number) =>
  ms < HOUR ? `${Math.max(1, Math.round(ms / MIN))} dk` : ms < DAY ? `${(ms / HOUR).toFixed(1).replace(".", ",")} sa` : `${(ms / DAY).toFixed(1).replace(".", ",")} gün`;
const pct = (x: number) => `%${Math.round(x * 100)}`;

export function grade(score: number) {
  if (score >= 90) return { label: "Mükemmel", tone: "teal" };
  if (score >= 75) return { label: "Çok iyi", tone: "teal" };
  if (score >= 60) return { label: "İyi", tone: "amber" };
  if (score >= 45) return { label: "Geliştirilmeli", tone: "amber" };
  return { label: "Yetersiz", tone: "rose" };
}

const answered = (c: ConvMemo) => typeof c.r === "number";
/** Ekip yazdı ama ilk yanıtın süresi bilinmiyor (Meta sohbetin başını vermedi, 20+ mesaj): yanıtlı sayılır, süre oranlarına girmez */
const timeUnknown = (c: ConvMemo) => !answered(c) && !!c.a;
/** Yanıt için tanınan süre: mesaide gelen mesaja 1 mesai saati, mesai dışında gelene ertesi iş günü 10:00 */
const replyDeadline = (c: ConvMemo) => (isWorkTime(c.f!) ? HOUR : MORNING_GRACE);
/**
 * Yanıt süresi henüz dolmamış, ekibin hiç yazmadığı sohbet: puana ve sayılara girmez (1.12: Cuma akşamı gelen mesajlar
 * Cumartesi 07:00'de "yanıtsız" sayılıp puanı düşürüyordu; eskiden yalnız son 1 saat dışarıda kalıyordu)
 */
const pending = (c: ConvMemo, now: number) =>
  // en uzun mesaisiz ara Cumartesi 13:00 → Pazartesi 08:30 (43,5 sa) + 90 dk: 3 günden eski sohbet bekliyor olamaz (gün gün
  // hesap yüzlerce eski yanıtsız sohbette sayfayı saniyelerce yavaşlatıyordu)
  !answered(c) && !c.a && now - c.f! < 3 * DAY && workMs(c.f!, now) <= replyDeadline(c);
/** Aralıkta mesai dışı süre var mı (1 günden uzun aralıkta hep vardır; hesap gerekmez) */
const spansOffHours = (from: number, to: number) => to - from > DAY || to - from > workMs(from, to);

/** Dönemde ilk mesajı gelen ve yanıt süresi dolan (ya da yanıtlanan) sohbet mi; from null = tüm zamanlar */
const inPeriod = (c: ConvMemo, now: number, from: number | null) =>
  typeof c.f === "number" && (from === null || c.f >= from) && c.f <= now && !pending(c, now);
/** İlk yanıta kadar geçen mesai süresi */
const workReply = (c: ConvMemo) => workMs(c.f!, c.f! + (c.r as number));
/** İlk yanıt mesai dışında (kendi zamanında) mı verildi */
const repliedOffHours = (c: ConvMemo) => answered(c) && !isWorkTime(c.f! + (c.r as number));

/**
 * Dönemin ham puanı: mesai içi yanıt hızı 40 + 1 mesai saati içinde yanıt 25 + mesai dışı mesajlara ertesi iş günü 10:00'a
 * kadar yanıt 20 + yanıtsız bırakmama 15, artı mesai dışı katkı (en çok +10). Hepsi oran / medyan: gelen sohbet sayısı puanı
 * tek başına değiştirmez.
 */
function rawScore(convs: Record<string, ConvMemo>, now: number, from: number | null) {
  const list = Object.values(convs).filter((c) => inPeriod(c, now, from));
  // süre oranları yalnız ilk yanıt süresi bilinen (ya da hiç yanıtlanmayan) sohbetlerden
  const timed = list.filter((c) => !timeUnknown(c));
  const work = timed.filter((c) => isWorkTime(c.f!));
  const off = timed.filter((c) => !isWorkTime(c.f!));

  const workTimes = work.filter(answered).map(workReply);
  const workMedian = median(workTimes);
  const workWithinHour = work.length ? workTimes.filter((t) => t <= HOUR).length / work.length : null;
  const morningOnTime = off.length ? off.filter((c) => answered(c) && workReply(c) <= MORNING_GRACE).length / off.length : null;
  const neverAnswered = list.filter((c) => !answered(c) && !c.a).length;
  // mesai dışı katkı: müşteri mesai dışında beklerken (mesai dışında yazdı ya da mesai bitti) mesaiyi beklemeden cevap verdi mi
  const waitedOff = timed.filter((c) => spansOffHours(c.f!, answered(c) ? c.f! + (c.r as number) : now));
  const ownTime = waitedOff.filter(repliedOffHours);
  const ownRatio = waitedOff.length ? ownTime.length / waitedOff.length : null;

  const parts: ScorePart[] = [
    {
      key: "hiz",
      label: "Mesai içi yanıt hızı",
      max: WEIGHTS.hiz,
      points: workMedian === null ? WEIGHTS.hiz : speedPoints(workMedian),
      value: workMedian === null ? "—" : `medyan ${durationText(workMedian)}`,
      hint: "Mesai saatinde gelen mesajlara medyan ilk yanıt süresi; süre yalnız mesai saatinden sayılır (17:20'de gelip ertesi sabah 08:40'ta yanıtlanan mesaj 20 dk). 5 dakika ve altı tam puan.",
      noData: workMedian === null,
      n: workTimes.length,
    },
    {
      key: "saat",
      label: "1 mesai saati içinde yanıt",
      max: WEIGHTS.saat,
      points: workWithinHour === null ? WEIGHTS.saat : workWithinHour * WEIGHTS.saat,
      value: workWithinHour === null ? "—" : pct(workWithinHour),
      hint: "Mesai saatinde gelen sohbetlerden 1 mesai saati içinde yanıtlananların oranı.",
      noData: workWithinHour === null,
      n: work.length,
    },
    {
      key: "sabah",
      label: "Mesai dışı mesajlara sabah yanıtı",
      max: WEIGHTS.sabah,
      points: morningOnTime === null ? WEIGHTS.sabah : morningOnTime * WEIGHTS.sabah,
      value: morningOnTime === null ? "—" : `${pct(morningOnTime)} · ${off.length} sohbet`,
      hint: "Mesai dışında (hafta içi 17:30 sonrası ve 08:30 öncesi, Cumartesi 13:00 sonrası, Pazar) gelen mesajlardan ertesi iş günü 10:00'a kadar yanıtlananların oranı. Kendi zamanında verilen cevap zamanında sayılır.",
      noData: morningOnTime === null,
      n: off.length,
    },
    {
      key: "cevapsiz",
      label: "Yanıtsız bırakmama",
      max: WEIGHTS.cevapsiz,
      points: list.length ? (1 - neverAnswered / list.length) * WEIGHTS.cevapsiz : WEIGHTS.cevapsiz,
      value: list.length ? `${neverAnswered} yanıtsız / ${list.length}` : "—",
      hint: "Hiç yanıt verilmeyen sohbetlerin oranı düştükçe puan artar.",
      noData: !list.length,
      n: list.length,
    },
    {
      key: "katki",
      label: "Mesai dışı katkı (artı puan)",
      max: BONUS_MAX,
      points: ownRatio === null ? 0 : ownRatio * BONUS_MAX,
      value: ownRatio === null ? "—" : `${ownTime.length} cevap · ${pct(ownRatio)}`,
      hint: "Müşteri mesai dışında beklerken mesaiyi beklemeden, kendi zamanında cevap verdiği sohbetlerin oranı. Artı puandır; toplam 100'ü geçmez.",
      noData: ownRatio === null,
      n: waitedOff.length,
      bonus: true,
    },
  ];
  return {
    parts,
    stats: {
      conversations: list.length,
      answered: list.filter((c) => answered(c) || timeUnknown(c)).length,
      offHours: off.length,
      ownTimeReplies: list.filter(repliedOffHours).length,
      workMedian,
      allMedian: median(list.filter(answered).map((c) => c.r as number)),
      workWithinHour,
      neverAnswered,
    },
  };
}

/** Puan: dönemin ham sonucu, az sohbetli bölümlerde kişinin 90 günlük düzeyiyle dengelenmiş (bkz. BALANCE_K) */
export function responderScore(convs: Record<string, ConvMemo>, now: number, days = 30) {
  const raw = rawScore(convs, now, now - days * DAY);
  const base = days < BASE_DAYS ? rawScore(convs, now, now - BASE_DAYS * DAY) : null;
  const parts: ScorePart[] = raw.parts.map((p) => {
    const b = base?.parts.find((x) => x.key === p.key);
    if (!b || b.noData) return p;
    const n = p.n ?? 0;
    return { ...p, points: (n * p.points + BALANCE_K * b.points) / (n + BALANCE_K), balanced: n < BALANCE_K };
  });
  const sum = parts.reduce((s, p) => s + p.points, 0);
  const score = Math.min(100, Math.round(sum));
  return {
    score,
    grade: grade(score),
    parts: parts.map((p) => ({ ...p, points: Math.round(p.points * 10) / 10 })),
    stats: raw.stats,
  };
}

/**
 * Bugün / Genel Bakış / sabah özeti için mesaj yanıt özeti: Performans sayfasıyla aynı kural (süre yalnız mesai saatinden,
 * yanıt süresi dolmamış sohbet sayılmaz). 1.12: bu kartlar duvar saatiyle ölçüyordu; hafta sonu gelen mesaj "1 gün" görünüyordu.
 */
export function replySummary(convs: Record<string, ConvMemo>, now: number, from: number | null) {
  return rawScore(convs, now, from).stats;
}

/** "Yanıtsız sohbet" sayısının arkasındaki sohbetler (ekip hiç yazmadı), en yeni önce: panelde hangileri olduğu görünsün */
export function unansweredConvs(convs: Record<string, ConvMemo>, now: number, days = 30) {
  return Object.entries(convs)
    .filter(([, c]) => inPeriod(c, now, now - days * DAY) && typeof c.r !== "number" && !c.a)
    .map(([id, c]) => ({ id, l: c.l, f: c.f as number, c: c.c }))
    .sort((a, b) => b.f - a.f);
}

export type WeekPoint = { from: number; count: number; median: number | null; withinHour: number | null };

/** Haftalık eğilim: son N haftada gelen sohbet sayısı, mesai içi medyan ilk yanıt süresi (mesai saatiyle) ve 1 mesai saati içinde yanıt oranı (eski önce) */
export function weeklyTrend(convs: Record<string, ConvMemo>, now: number, weeks = 8): WeekPoint[] {
  const out: WeekPoint[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const to = now - w * 7 * DAY;
    const from = to - 7 * DAY;
    // yanıt süresi dolmamış sohbetler henüz sayılmaz (puandaki gibi)
    const list = Object.values(convs).filter((c) => typeof c.f === "number" && c.f >= from && c.f < to && c.f <= now && !pending(c, now));
    const work = list.filter((c) => !timeUnknown(c) && isWorkTime(c.f!));
    const times = work.filter(answered).map(workReply);
    out.push({
      from,
      count: list.length,
      median: median(times),
      withinHour: work.length ? times.filter((t) => t <= HOUR).length / work.length : null,
    });
  }
  return out;
}

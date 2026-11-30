// lib/ga4.ts
// GA4 verisini panelde göstermek için Google Analytics Data API (yalnız sunucu) · 25.11.2026.
// Yöntem DND Homes panelinden (dnd-homes-yenileme/cms/src/lib/ga4.ts): servis hesabı JSON'u ile imzalı JWT → erişim anahtarı →
// REST çağrısı. Kütüphane yok (@google-analytics/data ~40 MB gRPC getirir). Anahtar yalnız ortam değişkeninden okunur, loglanmaz.
//   GA4_PROPERTY_ID            → DND Cyprus mülk numarası (G-M944YNCLQ2'nin mülkü)
//   GA4_SERVICE_ACCOUNT_JSON   → servis hesabı anahtar dosyasının TAMAMI (Vercel, Sensitive)
// Aynı rapor 5 dk bellekte tutulur (GA4 kotası + sayfa hızı). Hata paneli düşürmez: { ok:false, hata } döner.

import crypto from "node:crypto";

type Key = { client_email: string; private_key: string };
export type Ga4Row = { dims: string[]; vals: number[] };
export type Ga4Report = { rows: Ga4Row[]; totals: number[] };
export type Ga4Result<T> = { ok: true; data: T } | { ok: false; error: string; notConfigured?: boolean };

let token: { value: string; until: number } | null = null;
const cache = new Map<string, { until: number; data: unknown }>();
const CACHE_MS = 5 * 60_000;

function readKey(): Key | null {
  try {
    const raw = (process.env.GA4_SERVICE_ACCOUNT_JSON || "").trim();
    if (!raw) return null;
    const k = JSON.parse(raw) as Key;
    return k.client_email && k.private_key ? k : null;
  } catch {
    return null;
  }
}

export const ga4PropertyId = () => (process.env.GA4_PROPERTY_ID || "").trim().replace(/^properties\//, "");
export const ga4Configured = () => !!readKey() && /^\d+$/.test(ga4PropertyId());
/** Panelde "şu hesaba okuma izni verin" diye gösterilir (gizli değil) */
export const ga4ServiceEmail = () => readKey()?.client_email ?? null;

async function accessToken(k: Key): Promise<string> {
  if (token && token.until > Date.now() + 60_000) return token.value;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: k.client_email,
    aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    iat: now,
    exp: now + 3600,
  })}`;
  const sig = crypto.createSign("RSA-SHA256").update(body).sign(k.private_key).toString("base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${body}.${sig}` }),
    cache: "no-store",
  });
  const j = (await r.json()) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!j.access_token) throw new Error(`Google kimlik doğrulaması reddetti (${j.error_description || r.status})`);
  token = { value: j.access_token, until: Date.now() + (j.expires_in || 3600) * 1000 };
  return token.value;
}

/** runReport / runRealtimeReport; değerler sayıya çevrilmiş döner */
export async function ga4Report(body: Record<string, unknown>, kind: "runReport" | "runRealtimeReport" = "runReport"): Promise<Ga4Result<Ga4Report>> {
  const k = readKey();
  const id = ga4PropertyId();
  if (!k || !/^\d+$/.test(id)) return { ok: false, notConfigured: true, error: "GA4 okuma anahtarı ya da mülk numarası tanımlı değil." };
  const cacheKey = `${id}|${kind}|${JSON.stringify(body)}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.until > Date.now()) return { ok: true, data: hit.data as Ga4Report };
  try {
    const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${id}:${kind}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await accessToken(k)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    const j = (await r.json()) as {
      rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
      totals?: { metricValues?: { value: string }[] }[];
      error?: { message?: string; status?: string };
    };
    if (j.error) {
      const denied = j.error.status === "PERMISSION_DENIED";
      return { ok: false, error: denied ? "Servis hesabının bu GA4 mülkünde okuma izni yok." : `GA4: ${j.error.status || ""} ${j.error.message || ""}`.trim() };
    }
    const rows = (j.rows || []).map((row) => ({
      dims: (row.dimensionValues || []).map((d) => d.value),
      vals: (row.metricValues || []).map((m) => Number(m.value) || 0),
    }));
    // Boyutsuz sorguda GA4 toplamı `totals` alanında değil tek satırda döndürüyor (metricAggregations istenmedikçe);
    // panel toplamları 0 gösteriyordu (26.11.2026, ilk gerçek veriyle görüldü)
    const hasDims = Array.isArray(body.dimensions) && body.dimensions.length > 0;
    const data: Ga4Report = {
      rows,
      totals: j.totals?.[0]?.metricValues?.length
        ? j.totals[0].metricValues.map((m) => Number(m.value) || 0)
        : !hasDims && rows.length === 1 ? rows[0].vals : [],
    };
    cache.set(cacheKey, { until: Date.now() + (kind === "runRealtimeReport" ? 30_000 : CACHE_MS), data });
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: (e as Error).message || "GA4'e ulaşılamadı." };
  }
}

export const CHANNEL_TR: Record<string, string> = {
  "Organic Search": "Organik arama",
  "Paid Search": "Ücretli arama (Google Ads)",
  "Organic Social": "Organik sosyal medya",
  "Paid Social": "Ücretli sosyal medya (Meta)",
  Direct: "Doğrudan",
  Referral: "Başka siteler",
  Email: "E-posta",
  Display: "Görüntülü reklam",
  "Cross-network": "Çapraz ağ (Performance Max)",
  "Organic Video": "Organik video",
  "Paid Video": "Ücretli video",
  "Organic Shopping": "Organik alışveriş",
  "Paid Other": "Diğer ücretli",
  "Organic Maps": "Haritalar",
  Unassigned: "Atanmamış",
  SMS: "SMS",
  // GA4'ün 2026'da eklediği kanal (chatgpt.com / ai-assistant); panelde İngilizce kalıyordu (1.12)
  "AI Assistant": "Yapay zekâ asistanları (ChatGPT vb.)",
};

/** GA4 şehir adlarını İngilizce verir ("Istanbul", "Famagusta"); panelde Türkçe adları (1.12). Listede olmayan olduğu gibi kalır. */
export const CITY_TR: Record<string, string> = {
  Istanbul: "İstanbul", Izmir: "İzmir", Izmit: "İzmit", Eskisehir: "Eskişehir", Diyarbakir: "Diyarbakır", Sanliurfa: "Şanlıurfa",
  Canakkale: "Çanakkale", Mugla: "Muğla", Tekirdag: "Tekirdağ", Corlu: "Çorlu", Kutahya: "Kütahya", Usak: "Uşak", Nigde: "Niğde",
  Nevsehir: "Nevşehir", Kirsehir: "Kırşehir", Kirikkale: "Kırıkkale", Corum: "Çorum", Agri: "Ağrı", Mus: "Muş", Igdir: "Iğdır",
  Bingol: "Bingöl", Gumushane: "Gümüşhane", Karabuk: "Karabük", Duzce: "Düzce", Sirnak: "Şırnak", Elazig: "Elazığ",
  Kahramanmaras: "Kahramanmaraş", Adiyaman: "Adıyaman", Balikesir: "Balıkesir", Aydin: "Aydın",
  Famagusta: "Gazimağusa", Nicosia: "Lefkoşa", Kyrenia: "Girne", Morphou: "Güzelyurt", Trikomo: "İskele", Iskele: "İskele",
  Lefka: "Lefke", Larnaca: "Larnaka", Limassol: "Limasol", Paphos: "Baf",
  London: "Londra", Warsaw: "Varşova", Krakow: "Krakov", Moscow: "Moskova", "Saint Petersburg": "St. Petersburg",
  Munich: "Münih", Cologne: "Köln", Vienna: "Viyana", Brussels: "Brüksel", Athens: "Atina", Rome: "Roma", Tehran: "Tahran",
  Kyiv: "Kiev", Bucharest: "Bükreş", Copenhagen: "Kopenhag", Lisbon: "Lizbon", Prague: "Prag", Belgrade: "Belgrad",
};

export const DEVICE_TR: Record<string, string> = { mobile: "Telefon", desktop: "Bilgisayar", tablet: "Tablet", "smart tv": "Akıllı TV" };

export const EVENT_TR: Record<string, string> = {
  generate_lead: "Form talebi",
  contact_whatsapp: "WhatsApp tıklaması",
  contact_phone: "Telefon tıklaması",
  contact_email: "E-posta tıklaması",
  brochure_download: "Broşür indirme",
  price_request_click: "Fiyat isteme",
  tour_start: "Sanal tur",
  floorplan_view: "Kat planı",
  view_item: "Proje görüntüleme",
};

/**
 * Dönem → GA4 tarih aralığı ve zaman serisi boyutu. Aylık dönemlerde aralık grafiğin ilk ayının 1'inden başlar (firstMonth
 * "2025-12"): 1.12'ye kadar "364daysAgo" / "2024-01-01" idi; toplam oturum, grafikte görünmeyen günleri de sayıyordu.
 */
export function ga4Range(period: "30g" | "90g" | "12a" | "tumu", firstMonth?: string) {
  if (period === "30g") return { dateRanges: [{ startDate: "29daysAgo", endDate: "today" }], timeDim: "date" as const };
  if (period === "90g") return { dateRanges: [{ startDate: "89daysAgo", endDate: "today" }], timeDim: "date" as const };
  const start = firstMonth && /^\d{4}-\d{2}$/.test(firstMonth) ? `${firstMonth}-01` : period === "12a" ? "364daysAgo" : "2024-01-01";
  return { dateRanges: [{ startDate: start, endDate: "today" }], timeDim: "yearMonth" as const };
}

/** GA4 "20261125" / "202611" → panel kova anahtarı "2026-11-25" / "2026-11" */
export function ga4TimeKey(v: string) {
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  if (/^\d{6}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}`;
  return v;
}

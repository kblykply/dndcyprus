// lib/lead-submit.ts
// Tüm formların ortak gönderimi: kaynak bilgisi + izin bayrakları ile /api/contact'a POST,
// başarıda generate_lead (Meta Pixel ve CAPI aynı eventId ile tekilleştirilir).

import { PROJECTS, localeFromPath, readConsent, setEnhancedConversionData, track } from "./analytics";
import { getAttribution } from "./attribution";

export type LeadPayload = {
  name: string;
  email: string;
  phone?: string;
  subject?: string;
  message?: string;
  project?: string;
  unitType?: string;
  /** "contact", "lead" … admin'de ve olaylarda form türü */
  form: string;
  /** honeypot */
  company?: string;
};

export type LeadSubmitResult = { ok: boolean; error?: string };

function newEventId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // eski tarayıcı
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Aynı form içeriği hata sonrası yeniden gönderilirse aynı eventId kullanılır: kayıt veritabanına düşüp yanıt ağda kaybolduysa
 * sunucu ikinci kaydı açmaz, Meta'da çift dönüşüm olmaz (1.12; önceden her basışta yeni kimlik üretiliyordu).
 */
const retryIds = new Map<string, { id: string; at: number }>();
const RETRY_MS = 30 * 60_000;
function eventIdFor(payload: LeadPayload) {
  const key = JSON.stringify([payload.form, payload.name, payload.email, payload.phone ?? "", payload.project ?? "", payload.subject ?? "", payload.message ?? "", payload.unitType ?? ""]);
  const prev = retryIds.get(key);
  if (prev && Date.now() - prev.at < RETRY_MS) return { key, id: prev.id };
  const id = newEventId();
  retryIds.set(key, { id, at: Date.now() });
  return { key, id };
}

export async function submitLead(payload: LeadPayload): Promise<LeadSubmitResult> {
  // Bot: sessizce başarılı say, kaydetme ve ölçme
  if (payload.company && payload.company.trim()) return { ok: true };

  const { key: retryKey, id: eventId } = eventIdFor(payload);
  const consent = readConsent();
  const consentFlags = { analytics: !!consent?.analytics, ads: !!consent?.ads };
  const pageUrl = `${location.origin}${location.pathname}${location.search}`;

  let res: Response;
  try {
    res = await fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        pageUrl,
        eventId,
        attribution: getAttribution(),
        consent: consentFlags,
      }),
    });
  } catch {
    return { ok: false, error: "network" };
  }

  if (!res.ok) {
    let error = "server";
    try {
      const j = (await res.json()) as { error?: unknown };
      if (typeof j?.error === "string") error = j.error;
    } catch {
      // gövde JSON değil
    }
    return { ok: false, error };
  }

  try {
    // Gelişmiş dönüşümler dönüşümden önce ayarlanmalı
    if (consentFlags.ads) {
      setEnhancedConversionData({
        email: payload.email,
        phone: payload.phone,
        locale: localeFromPath(location.pathname),
      });
    }
    track("generate_lead", { project: projectSlugOf(payload.project), form: payload.form }, { eventId });
  } catch {
    // ölçüm hatası kullanıcıya yansımaz
  }
  retryIds.delete(retryKey); // başarılı: aynı içerik bilerek yeniden gönderilirse yeni talep sayılır

  return { ok: true };
}

/**
 * Ölçüm olayında proje hep kısa adla (lagoon-verde): proje sayfası formu kısa adı, ana sayfa formu görünen adı ("Lagoon Verde")
 * gönderdiği için GA4 / Meta raporlarında aynı proje iki satıra bölünüyordu (1.12). Bilinmeyen değer olduğu gibi kalır.
 */
export function projectSlugOf(project: string | undefined) {
  const v = (project || "").trim();
  if (!v) return undefined;
  if (Object.prototype.hasOwnProperty.call(PROJECTS, v)) return v;
  const hit = Object.entries(PROJECTS).find(([, name]) => name.toLocaleLowerCase("tr") === v.toLocaleLowerCase("tr"));
  return hit ? hit[0] : v;
}

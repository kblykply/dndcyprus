// lib/content/item-merge.ts
// Liste kaydı düzenlenirken aynı kayıt başka yerden değişirse (çeviri kuyruğu diğer dilleri doldurdu, başka biri kaydetti)
// kaydetme o değişikliği silmesin (1.12.2026). Üç yönlü birleştirme: form açıldığındaki değer (taban), yöneticinin gönderdiği
// (benim) ve veritabanındaki güncel değer (onların). Yönetici bir alana dokunmadıysa ve alan bu arada değiştiyse güncel değer
// korunur; dokunduğu alanda onun yazdığı geçerli.
import { createHash } from "crypto";
import { CONTENT_LOCALES } from "./core";
import type { ItemFieldDef } from "./admin";

type Def = { shared: ItemFieldDef[]; perLocale: ItemFieldDef[] };

/** Kaydın formda görünen metinleri (alan adı → metin; etiketler virgülle) */
export function itemFormValues(def: Def, d: Record<string, unknown>) {
  const out: Record<string, string> = {};
  for (const f of def.shared) out[f.key] = String(d[f.key] ?? "");
  for (const f of def.perLocale) {
    const per = (d[f.key] ?? {}) as Record<string, unknown>;
    for (const l of CONTENT_LOCALES) {
      const v = per[l];
      out[`${l}.${f.key}`] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
    }
  }
  return out;
}

/** Tarayıcı çok satırlı alanı CRLF ile gönderir; baştaki/sondaki boşluk kayıtta zaten atılır */
export const norm = (v: string) => v.replace(/\r\n?/g, "\n").trim();
export const fieldHash = (v: string) => createHash("sha256").update(norm(v)).digest("base64url").slice(0, 16);

/** Formun gizli "$base" alanı: açıldığındaki değerlerin kısa özetleri */
export function baseOf(values: Record<string, string>) {
  return JSON.stringify(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, fieldHash(v)])));
}

export function parseBase(raw: unknown): Record<string, string> | null {
  try {
    const o = JSON.parse(String(raw ?? ""));
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/**
 * data'yı yerinde günceller: tabana göre "benim" tarafı değişmemiş, "onların" tarafı değişmiş alanlarda onların değeri alınır.
 * base: alan adı → taban özeti; mine: alan adı → benim metnim; theirs: veritabanındaki güncel data. Kaç alan korunduğunu döner.
 */
export function mergeUntouched(
  def: Def,
  data: Record<string, unknown>,
  base: Record<string, string>,
  mine: Record<string, string>,
  theirs: Record<string, unknown>,
  /** true dönen alan/dilde her durumda benim değerim kalır */
  keepMine?: (key: string, locale: string) => boolean,
) {
  const now = itemFormValues(def, theirs);
  const take = (name: string) => base[name] !== undefined && fieldHash(mine[name] ?? "") === base[name] && fieldHash(now[name] ?? "") !== base[name];
  let kept = 0;
  for (const f of def.shared) {
    if (!take(f.key)) continue;
    if (theirs[f.key] === undefined || theirs[f.key] === "") delete data[f.key];
    else data[f.key] = theirs[f.key];
    kept++;
  }
  for (const f of def.perLocale) {
    const per = { ...((data[f.key] ?? {}) as Record<string, unknown>) };
    const cur = (theirs[f.key] ?? {}) as Record<string, unknown>;
    for (const l of CONTENT_LOCALES) {
      if (keepMine?.(f.key, l) || !take(`${l}.${f.key}`)) continue;
      per[l] = cur[l] ?? (f.kind === "tags" ? [] : "");
      kept++;
    }
    data[f.key] = per;
  }
  return kept;
}

/** Taban olarak bir data'nın özetleri (yazım sırasında kayıt değiştiyse ikinci birleştirme için) */
export const hashesOf = (def: Def, d: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(itemFormValues(def, d)).map(([k, v]) => [k, fieldHash(v)]));

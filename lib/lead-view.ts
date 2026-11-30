// lib/lead-view.ts — Satış Talepleri'nin hızlı filtreleri (Bugün aranacaklar, sorumlu, cevap bekleyen mesaj, numara vermedi).
// Ekrandaki liste ve "Excel indir" aynı süzgeçten geçer (30.11: Excel bu filtreleri atlayıp bütün talepleri veriyordu).
import { dueFollowUps } from "./lead-followup";
import { isNoNumberLead, threadsByLead, waitingSince } from "./meta-msg-view";
import type { MetaMsgState } from "./meta-messages";

export type QuickParams = { takip?: string; sorumlu?: string; mesaj?: string };
type ViewLead = {
  id: number;
  status: string;
  statusAt?: Date | null;
  form?: string | null;
  phone?: string | null;
  email?: string | null;
  assignee?: string | null;
  followUpAt?: Date | null;
};

/** Hızlı filtreleri uygular; "cevap bekleyenler"de en uzun bekleyen en üstte */
export function quickFilter<T extends ViewLead>(rows: T[], p: QuickParams, msgState: MetaMsgState | null | undefined, now = new Date()) {
  const threads = threadsByLead(msgState);
  const waitOf = (r: T) => waitingSince(threads.get(r.id), r, now.getTime());
  const due = new Set(dueFollowUps(rows, now).map((r) => r.id));
  const out = rows
    .filter((r) => p.takip !== "1" || due.has(r.id))
    .filter((r) => !p.sorumlu || (p.sorumlu === "-" ? !r.assignee : r.assignee === p.sorumlu))
    .filter((r) => p.mesaj !== "cevap" || waitOf(r) !== null)
    .filter((r) => p.mesaj !== "numarasiz" || isNoNumberLead(r));
  if (p.mesaj === "cevap") out.sort((a, b) => (waitOf(a) ?? 0) - (waitOf(b) ?? 0));
  return out;
}

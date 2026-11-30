// lib/sync-lock.ts — aynı eşitlemenin (Meta formları / Meta mesajları) iki kopyası aynı anda çalışmasın. 10 dakikalık zamanlanmış
// görev ile "Meta'dan çek" düğmesi çakışınca ikisi de aynı yeni talebi bulup iki kez açıyordu (30.11 denetimi). Kilit SyncState'te
// süreli kira: satırın updatedAt'i süreden eskiyse tek UPDATE ile alınır (aynı anda iki çalışmadan yalnız biri satır sayısı 1 alır).
import { prisma } from "@/lib/prisma";

const keyOf = (name: string) => `kilit:${name}`;

/** Kilidi almaya çalışır; başka çalışma sürüyorsa false. `ms` kiranın en uzun süresi (çalışma çökerse kilit kendiliğinden düşer). */
export async function acquireSyncLock(name: string, ms: number): Promise<boolean> {
  const key = keyOf(name);
  const now = Date.now();
  try {
    await prisma.syncState.create({ data: { key, data: { at: now } } });
    return true;
  } catch {
    const r = await prisma.syncState.updateMany({ where: { key, updatedAt: { lt: new Date(now - ms) } }, data: { data: { at: now }, updatedAt: new Date(now) } });
    return r.count === 1;
  }
}

/** Kilidi bırakır (süreyi geçmişe çeker) */
export async function releaseSyncLock(name: string) {
  await prisma.syncState.updateMany({ where: { key: keyOf(name) }, data: { data: { at: 0 }, updatedAt: new Date(0) } }).catch(() => null);
}

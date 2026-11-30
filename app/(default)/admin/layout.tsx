// app/(default)/admin/layout.tsx
// Panel kabuğu: sol menü + içerik. Menüdeki "aranmayı bekleyen" sayısı yalnız geçerli oturumda sunucuda okunur.
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminShell from "@/app/(default)/admin/AdminShell";
import { ADMIN_SESSION_COOKIE, readAdminSession } from "@/lib/admin-session";
import { activeAdminSession } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Yönetim Paneli | DND Cyprus",
  robots: { index: false, follow: false },
};

async function waitingCount(loggedIn: boolean): Promise<number | null> {
  if (!loggedIn || !(process.env.DATABASE_URL || "").trim()) return null;
  try {
    return await prisma.contactMessage.count({ where: { status: "yeni" } });
  } catch {
    return null; // durum kolonu henüz yoksa menü sayısız görünür
  }
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const cookie = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value;
  const signed = await readAdminSession(cookie);
  const [session, waiting] = await Promise.all([signed ? activeAdminSession(cookie) : null, waitingCount(!!signed)]);
  // imzası geçerli ama kişi silinmiş / girişi kapatılmış: çerez silinip giriş sayfasına (8 saat beklemeden). Şifre belirleme
  // bağlantısı oturumsuz da açılır: o sayfada yönlendirilmez (bağlantı kaybolmasın); diğerlerinde girişten sonra aynı yere dönülür
  if (signed && !session) {
    const path = (await headers()).get("x-admin-path") || "/admin/bugun";
    if (!path.startsWith("/admin/sifre")) redirect(`/admin/logout?${new URLSearchParams({ next: path })}`);
  }
  return (
    <AdminShell waiting={waiting} user={(session?.name || process.env.ADMIN_USER || "Yönetici").slice(0, 40)} role={session?.role ?? "admin"}>
      {children}
    </AdminShell>
  );
}

"use server";
// app/(default)/admin/kullanicilar/actions.ts — panel kullanıcısı ekle, şifre yenile, kapat/aç, sil (yalnız yönetici)
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/admin-auth";
import { INVITE_FLASH, cleanUsername, hashPassword, newInvite, passwordProblem, updatePanelUsers, type PanelUser } from "@/lib/panel-users";
import { sendInviteEmail } from "@/lib/invite-email";
import { SITE_URL } from "@/lib/seo";

// "use server" dosyası yalnız async fonksiyon dışa aktarabilir: sabitler lib/panel-users'ta
/** Bağlantı yöneticiye bir kez gösterilir (adres çubuğuna düşmez); kişinin e-postası varsa doğrudan ona da gider */
async function flashInvite(u: { user: string; name: string; email?: string }, token: string, reset = false) {
  const url = `${SITE_URL}/admin/sifre?u=${encodeURIComponent(u.user)}&t=${token}`;
  const mailed = u.email ? await sendInviteEmail({ name: u.name, user: u.user, email: u.email, url, reset }).catch(() => false) : null;
  (await cookies()).set(INVITE_FLASH, JSON.stringify({ user: u.user, name: u.name, url, mailed: mailed === true ? u.email : null }), {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/admin/kullanicilar",
    maxAge: 600,
  });
  return mailed === true;
}

const back = (q: Record<string, string>) => redirect(`/admin/kullanicilar?${new URLSearchParams(q)}`);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Liste değişiklikleri updatePanelUsers ile kilit altında yapılır (aynı anda giriş ya da ikinci bir işlem değişikliği ezmesin);
// kilit içinde yönlendirme yapılmaz, sonuç dışarıda bildirilir.

export async function createUser(formData: FormData) {
  await requireRole("admin", "/admin/kullanicilar");
  const user = cleanUsername(formData.get("user"));
  const name = String(formData.get("name") || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const role = formData.get("role") === "admin" ? "admin" : "satis";
  const email = String(formData.get("email") || "").trim().toLowerCase().slice(0, 254);
  if (!user) back({ hata: "Kullanıcı adı 3–30 karakter olmalı: harf, rakam, nokta, tire." });
  if (!name) back({ hata: "Ad gerekli (notlarda bu ad görünür)." });
  if (email && !EMAIL_RE.test(email)) back({ hata: "E-posta adresi geçersiz." });
  if (user === (process.env.ADMIN_USER || "").toLowerCase()) back({ hata: "Bu kullanıcı adı ana yöneticinin adı." });
  // kişi şifresini davet bağlantısıyla kendisi belirler (yönetici şifre girmez)
  const inv = newInvite();
  const row: PanelUser = {
    user: user!,
    name,
    role,
    ...(email ? { email } : {}),
    active: true,
    hash: "",
    invite: inv.invite,
    createdAt: new Date().toISOString(),
  };
  const added = await updatePanelUsers((users) => {
    if (users.some((u) => u.user === row.user)) return false;
    users.push(row);
    return true;
  });
  if (!added) back({ hata: "Bu kullanıcı adı zaten var." });
  const mailed = await flashInvite(row, inv.token);
  revalidatePath("/admin/kullanicilar");
  back({
    tamam: mailed
      ? `${name} eklendi. Şifre belirleme bağlantısı ${row.email} adresine gönderildi.`
      : `${name} eklendi. Aşağıdaki bağlantıyı kişiye gönderin; şifresini kendisi belirleyecek.`,
  });
}

export async function resetPassword(formData: FormData) {
  await requireRole("admin", "/admin/kullanicilar");
  const user = cleanUsername(formData.get("user"));
  const pw = String(formData.get("password") || "");
  const problem = passwordProblem(pw);
  if (problem) back({ hata: problem });
  const hash = await hashPassword(pw);
  const name = await updatePanelUsers((users) => {
    const found = users.find((u) => u.user === user);
    if (!found) return null;
    found.hash = hash;
    found.sessionsFrom = new Date().toISOString(); // eski şifreyle açılmış oturumlar düşer
    delete found.invite; // şifre yönetici tarafından kondu: açıkta kalan şifre belirleme bağlantısı geçersiz (1.12)
    return found.name;
  });
  if (!name) back({ hata: "Kullanıcı bulunamadı." });
  revalidatePath("/admin/kullanicilar");
  back({ tamam: `${name} için yeni şifre kaydedildi.` });
}

export async function updateUser(formData: FormData) {
  await requireRole("admin", "/admin/kullanicilar");
  const user = cleanUsername(formData.get("user"));
  const op = String(formData.get("op") || "");
  const email = String(formData.get("email") || "").trim().toLowerCase().slice(0, 254);
  if (op === "eposta" && email && !EMAIL_RE.test(email)) back({ hata: "E-posta adresi geçersiz." });
  let inviteCancelled = false;
  const name = await updatePanelUsers((users) => {
    const i = users.findIndex((u) => u.user === user);
    if (i < 0) return null;
    const found = users[i];
    if (op === "sil") users.splice(i, 1);
    if (op === "kapat" || op === "ac") found.active = op === "ac";
    // kapatılınca açık oturumlar düşer; sonra yeniden açılsa da eski oturumlar geri gelmez
    if (op === "kapat") found.sessionsFrom = new Date().toISOString();
    // kapatılan kişinin ya da e-postası düzeltilen kişinin eski şifre belirleme bağlantısı geçersiz (yanlış adrese gitmiş olabilir; 1.12)
    if (op === "kapat" || (op === "eposta" && (found.email || "") !== email)) {
      if (found.invite) inviteCancelled = true;
      delete found.invite;
    }
    if (op === "eposta") found.email = email || undefined;
    return found.name;
  });
  if (!name) back({ hata: "Kullanıcı bulunamadı." });
  revalidatePath("/admin/kullanicilar");
  back({
    tamam:
      op === "sil"
        ? `${name} silindi.`
        : op === "kapat"
          ? `${name} girişi kapatıldı (açık oturumu da hemen kapandı).`
          : op === "ac"
            ? `${name} girişi açıldı.`
            : inviteCancelled
              ? "Kaydedildi. Eski şifre belirleme bağlantısı iptal edildi; gerekirse yeni bağlantı gönderin."
              : "Kaydedildi.",
  });
}

/** Davet / şifre yenileme bağlantısı (önceki bağlantı geçersiz olur; mevcut şifre bağlantı kullanılana kadar çalışır) */
export async function inviteUser(formData: FormData) {
  await requireRole("admin", "/admin/kullanicilar");
  const user = cleanUsername(formData.get("user"));
  const inv = newInvite();
  const found = await updatePanelUsers((users) => {
    const u = users.find((x) => x.user === user);
    if (!u) return null;
    u.invite = inv.invite;
    return { ...u };
  });
  if (!found) back({ hata: "Kullanıcı bulunamadı." });
  const mailed = await flashInvite(found!, inv.token, !!found!.hash);
  revalidatePath("/admin/kullanicilar");
  back({ tamam: mailed ? `${found!.name} için bağlantı ${found!.email} adresine gönderildi.` : `${found!.name} için yeni bağlantı hazır.` });
}

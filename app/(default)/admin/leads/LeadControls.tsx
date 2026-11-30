// app/(default)/admin/leads/LeadControls.tsx
"use client";

import type { ReactNode, SelectHTMLAttributes, ButtonHTMLAttributes } from "react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

/** Seçim değişince bulunduğu formu gönderir (durum, proje, kaynak, dönem) */
export function AutoSubmitSelect(props: SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  // değer anahtarda: adres değişince (ör. Filtreleri temizle, menüden Satış Talepleri) Next bileşeni yeniden kurmaz ve açılır kutu
  // eski seçimi gösterirdi ("Sayfada 50" ama liste 10); yeni varsayılan değerle yeniden kurulur (30.11)
  return <select key={String(props.defaultValue ?? "")} {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}

/** Sayfa, sekme ya da filtre değişince (bileşenler yeniden kurulmaz) seçili satırlar ve sayaç sıfırlanır */
function useClearOnNavigate(formId: string, after?: () => void) {
  const q = useSearchParams().toString();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const form = document.getElementById(formId);
    form?.querySelectorAll<HTMLInputElement>('input[name="ids"]').forEach((c) => (c.checked = false));
    after?.();
    form?.dispatchEvent(new Event("change", { bubbles: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, formId]);
}

/** Tablodaki bütün satır kutularını seçer; toplu durum çubuğunda seçili sayısını gösterir */
export function SelectAll({ formId }: { formId: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useClearOnNavigate(formId, () => {
    if (ref.current) ref.current.checked = false;
  });
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label="Bu sayfadaki bütün talepleri seç"
      className="h-4 w-4 rounded border-slate-300 accent-[#0d6570]"
      onChange={(e) => {
        const form = document.getElementById(formId);
        form?.querySelectorAll<HTMLInputElement>('input[name="ids"]').forEach((c) => (c.checked = e.currentTarget.checked));
        form?.dispatchEvent(new Event("change", { bubbles: true }));
      }}
    />
  );
}

export function SelectedCount({ formId }: { formId: string }) {
  const [n, setN] = useState(0);
  useClearOnNavigate(formId, () => setN(0));
  return (
    <span
      ref={(el) => {
        const form = el ? document.getElementById(formId) : null;
        if (!form || (form as HTMLFormElement & { __sayac?: boolean }).__sayac) return;
        (form as HTMLFormElement & { __sayac?: boolean }).__sayac = true;
        form.addEventListener("change", () => setN(form.querySelectorAll('input[name="ids"]:checked').length));
      }}
      className="text-xs text-slate-500"
    >
      {n ? `${n} talep seçili` : "Toplu işlem için satır seçin"}
    </span>
  );
}

/** Gönderimden önce onay ister (silme düğmeleri) */
export function ConfirmButton({ message, className, children, ...rest }: { message: string; className?: string; children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick" | "className" | "children">) {
  return (
    <button
      type="submit"
      className={className}
      {...rest}
      onClick={(e) => {
        if (!window.confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </button>
  );
}

/**
 * Başka sayfadan "#talep" ile gelinince (Bugün, Genel Bakış, Performans) sayfayı kişinin kartına kaydırır; Next.js sayfa
 * geçişinde adres işaretine kaydırmadığı için (30.11 kullanıcı: "ilgili kişiye tıklayınca kart açılmıyor").
 */
export function ScrollToHash({ id, dep }: { id: string; dep: string | number }) {
  useEffect(() => {
    if (window.location.hash !== `#${id}`) return;
    const el = document.getElementById(id);
    if (!el) return;
    const t = window.setTimeout(() => el.scrollIntoView({ block: "start" }), 60);
    return () => window.clearTimeout(t);
  }, [id, dep]);
  return null;
}

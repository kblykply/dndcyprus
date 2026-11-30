// app/(default)/admin/icerik/liste/[col]/[key]/page.tsx — liste kaydı ekle ("yeni") / düzenle
import { blobUploadConfigured } from "@/lib/content/blob";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ensurePanelSession } from "@/lib/admin-auth";
import { baseOf, itemFormValues } from "@/lib/content/item-merge";
import { COLLECTIONS, isCollectionKey, listItems } from "@/lib/content/admin";
import ItemForm from "../../../ItemForm";
import { translationConfigured } from "@/lib/content/translate";

export const dynamic = "force-dynamic";

export default async function ItemPage({ params }: { params: Promise<{ col: string; key: string }> }) {
  const { col, key: rawKey } = await params;
  const key = decodeURIComponent(rawKey);
  const store = await cookies();
  await ensurePanelSession(store, `/admin/login?next=/admin/icerik/liste/${col}`);
  if (!isCollectionKey(col)) notFound();
  const def = COLLECTIONS[col];
  const isNew = key === "yeni";
  const { items } = await listItems(col);
  const item = isNew ? null : items.find((i) => i.key === key);
  if (!isNew && !item) notFound();

  const d = (item?.data ?? {}) as Record<string, unknown>;
  const initial = itemFormValues(def, d);
  if (isNew) for (const f of def.shared) if (f.kind === "date" && !initial[f.key]) initial[f.key] = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Famagusta" });

  return (
    <div className="mx-auto max-w-3xl">
      <Link href={`/admin/icerik/liste/${col}`} className="inline-flex items-center gap-2 text-sm font-medium text-teal-700 hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> {def.label}
      </Link>
      <h1 className="mt-4 text-[30px] font-bold leading-tight tracking-tight text-slate-950 sm:text-[36px]">{isNew ? `Yeni ${def.singular}` : def.editTitle}</h1>
      <p className="mt-1.5 text-sm text-slate-500">{def.desc}</p>
      {!isNew && def.viewHref ? (
        <a href={def.viewHref(key)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm font-medium text-teal-700 hover:underline">
          Sitede gör ↗
        </a>
      ) : null}
      <div className="mt-7">
        <ItemForm
          collection={col}
          itemKey={isNew ? "" : key}
          shared={def.shared}
          perLocale={def.perLocale}
          initial={initial}
          base={isNew ? "" : baseOf(initial)}
          published={item ? item.published : true}
          uploadEnabled={blobUploadConfigured()}
          autoTranslate={translationConfigured()}
          cancelHref={`/admin/icerik/liste/${col}`}
        />
      </div>
    </div>
  );
}

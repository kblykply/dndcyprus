// app/(polish)/not-found.tsx
// Bu dil kökünde notFound() (ör. silinmiş / olmayan blog yazısı) markalı 404'ü çizer; yoksa Next'in boş "404: This page could
// not be found." sayfası çıkıyordu (1.12 denetimi; TR kökünde zaten vardı). Eşleşmeyen adresler global-not-found'a gider.
import type { Metadata } from "next";
import NotFoundContent from "@/app/components/NotFoundContent";

export const metadata: Metadata = {
  title: { absolute: "Nie znaleziono strony (404) | DND Cyprus" },
  robots: { index: false, follow: true },
};

export default function NotFound() {
  return <NotFoundContent />;
}

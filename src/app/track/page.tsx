import type { Metadata } from "next";
import { PublicTrackClient } from "@/components/account/PublicTrackClient";
import { getStoreSettings } from "@/lib/store-settings-server";

export const metadata: Metadata = {
  title: "Track Your Order",
  description: "Check live NEXTVO order preparation, Ibadan dispatch rider status, and delivery timeline.",
};

export default async function TrackPage() {
  const settings = await getStoreSettings();
  return (
    <div className="section-wrap track-order-page">
      <PublicTrackClient whatsappNumber={settings.whatsappNumber} />
    </div>
  );
}

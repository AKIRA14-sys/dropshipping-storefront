import type { Metadata } from "next";
import Link from "next/link";
import { Clock, MapPin, MessageCircle, QrCode, Sparkles, Truck } from "lucide-react";
import { formatDeliveryWindow } from "@/lib/shipping";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { getPromoRuntimeState, getStoreSettings } from "@/lib/store-settings-server";
import { getActiveShippingZones } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Ibadan & Nationwide Delivery",
  description: "Same-day Ibadan local dispatch, 2–3 day nationwide delivery, and Pay on Delivery details.",
};
export const dynamic = "force-dynamic";

export default async function ShippingPage() {
  const [zones, settings] = await Promise.all([getActiveShippingZones(), getStoreSettings()]);
  const promo = await getPromoRuntimeState(settings);
  const whatsappHref = formatWhatsAppHref(
    settings.whatsappNumber,
    "Hello NEXTVO, I have a question about delivery to my area.",
  );

  return (
    <article className="section-wrap content-page">
      <span className="eyebrow">FAST IBADAN DISPATCH &amp; NATIONWIDE DELIVERY</span>
      <h1>Shipping &amp; delivery.</h1>
      <p className="lead">
        NEXTVO dispatches from <strong>{settings.storeLocation}</strong> using trusted local dispatch riders
        in Ibadan and fast nationwide logistics across Nigeria.
      </p>

      {promo.active && promo.remainingSpots > 0 && (
        <div className="content-callout">
          <strong>
            <Sparkles size={15} aria-hidden="true" /> First {promo.limit} Orders Offer ({promo.remainingSpots}{" "}
            spots left):
          </strong>{" "}
          {promo.freeIbadanDelivery ? "Free delivery inside Ibadan" : "Priority Ibadan dispatch"}
          {promo.giftLabel ? ` + ${promo.giftLabel}` : ""}. After {promo.limit} confirmed orders, standard
          Ibadan delivery is {formatPrice(settings.ibadanDeliveryFeeNgn, "NGN")}.
        </div>
      )}

      <div className="content-card-grid">
        <div className="content-card">
          <span className="card-num">
            <Clock size={17} />
          </span>
          <h2>Inside Ibadan</h2>
          <p>{settings.ibadanSameDayNote}</p>
        </div>

        <div className="content-card">
          <span className="card-num">
            <Truck size={17} />
          </span>
          <h2>Outside Ibadan</h2>
          <p>{settings.outsideIbadanDeliveryNote}</p>
        </div>

        <div className="content-card">
          <span className="card-num">
            <QrCode size={17} />
          </span>
          <h2>Pay on Delivery (Rider QR)</h2>
          <p>
            Available in {settings.podCoverage === "ibadan_only" ? "Ibadan / Oyo State" : "Nigeria"} with a{" "}
            {formatPrice(settings.commitmentFeeIbadanNgn, "NGN")} commitment fee (subtracted from your
            total!). Scan our rider&apos;s Paystack QR code on arrival to pay your balance.
          </p>
        </div>
      </div>

      {zones.length > 0 && (
        <section className="policy-section">
          <h2>Published state delivery zones</h2>
          <div className="shipping-zone-grid">
            {zones.map((zone) => {
              const eta = formatDeliveryWindow(zone.estimated_days_min, zone.estimated_days_max);
              return (
                <section className="shipping-zone-card" key={zone.id}>
                  <div className="shipping-zone-head">
                    <strong>
                      <MapPin size={16} /> {zone.name}
                    </strong>
                    <span className="shipping-zone-fee">
                      {zone.fee_ngn === 0 ? "Free" : formatPrice(zone.fee_ngn, "NGN")}
                    </span>
                  </div>
                  <p className="shipping-zone-states">
                    {zone.is_fallback ? "All other states in Nigeria" : zone.states.join(", ")}
                  </p>
                  {eta && <p className="shipping-zone-meta">Estimated window: {eta}</p>}
                  {zone.free_shipping_threshold_ngn !== null && (
                    <p className="shipping-zone-meta">
                      Free delivery on orders from {formatPrice(zone.free_shipping_threshold_ngn, "NGN")}
                    </p>
                  )}
                  {zone.delivery_note && <p className="shipping-zone-note">{zone.delivery_note}</p>}
                </section>
              );
            })}
          </div>
        </section>
      )}

      <div className="checkout-actions">
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="button whatsapp-solid-btn"
        >
          <MessageCircle size={16} aria-hidden="true" /> Ask About Delivery on WhatsApp
        </a>
        <Link href="/shop" className="button button-outline">
          Browse Products
        </Link>
      </div>
    </article>
  );
}

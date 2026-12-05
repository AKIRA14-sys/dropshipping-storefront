import type { Metadata } from "next";
import Link from "next/link";
import { Truck } from "lucide-react";
import { formatDeliveryWindow } from "@/lib/shipping";
import { getActiveShippingZones } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Shipping and delivery",
  description: "Published delivery zones, shipping rates and estimated dispatch windows.",
};
export const dynamic = "force-dynamic";

export default async function ShippingPage() {
  const zones = await getActiveShippingZones();

  return (
    <article className="section-wrap content-page">
      <span className="eyebrow">DELIVERY INFORMATION</span>
      <h1>Shipping & delivery.</h1>
      {zones.length > 0 ? (
        <>
          <p className="lead">
            Delivery fees are calculated automatically at checkout based on your selected Nigerian state.
          </p>
          <div className="shipping-zone-grid">
            {zones.map((zone) => {
              const eta = formatDeliveryWindow(zone.estimated_days_min, zone.estimated_days_max);
              return (
                <section className="shipping-zone-card" key={zone.id}>
                  <div className="shipping-zone-head">
                    <strong>
                      <Truck size={16} /> {zone.name}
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
        </>
      ) : (
        <>
          <p className="lead">
            The store has not yet published active delivery zones, charges or dispatch estimates.
          </p>
          <div className="content-callout">
            <strong>No delivery promise is live yet.</strong> Shipping rates will appear here automatically
            once active rows are configured in <code>public.shipping_zones</code>.
          </div>
          <section className="policy-section">
            <h2>Before purchases open</h2>
            <p>
              The store owner configures Nigerian state delivery zones, fees, optional free-shipping
              thresholds and estimated business days in Supabase before enabling Paystack checkout.
            </p>
          </section>
        </>
      )}
      <p>
        For questions, use the verified contact channel on the <Link href="/contact">Contact page</Link>, if
        one is published.
      </p>
    </article>
  );
}

import Link from "next/link";
import { Gift, Sparkles, Truck } from "lucide-react";
import type { PromoRuntimeState } from "@/types/store-settings";

export function FirstOrdersBanner({ promo }: { promo: PromoRuntimeState }) {
  if (!promo.active || promo.remainingSpots <= 0) return null;

  return (
    <section className="section-wrap first-orders-promo-wrap" aria-label="First 20 orders special offer">
      <div className="first-orders-promo-banner promo-reveal">
        <div className="first-orders-promo-main">
          <span className="first-orders-pill">
            <Sparkles size={13} aria-hidden="true" /> FIRST {promo.limit} ORDERS OFFER ·{" "}
            {promo.remainingSpots} OF {promo.limit} SPOTS LEFT
          </span>
          <h2>
            {promo.freeIbadanDelivery ? "Free Delivery Inside Ibadan" : "Priority Ibadan Dispatch"}
            {promo.giftLabel ? ` + ${promo.giftLabel}` : ""}!
          </h2>
          <p>
            Be among our first {promo.limit} confirmed buyers: enjoy{" "}
            {promo.freeIbadanDelivery ? "₦0 delivery inside Ibadan" : "fast local dispatch"}
            {promo.giftLabel ? ` plus a ${promo.giftLabel.toLowerCase()} in your package` : ""}. Offer stops
            automatically after {promo.limit} orders.
          </p>
        </div>
        <div className="first-orders-promo-side">
          <div className="first-orders-perks">
            {promo.freeIbadanDelivery && (
              <span>
                <Truck size={15} aria-hidden="true" /> Free inside Ibadan only
              </span>
            )}
            {promo.giftLabel && (
              <span>
                <Gift size={15} aria-hidden="true" /> {promo.giftLabel}
              </span>
            )}
          </div>
          <Link href="/shop" className="button button-dark shop-now-cta">
            Claim Offer Now
          </Link>
        </div>
      </div>
    </section>
  );
}

import Link from "next/link";
import { Sparkles } from "lucide-react";
import type { PromoRuntimeState } from "@/types/store-settings";

/**
 * First-N-orders promo, kept as a slim strip under the hero. It shows the same offer and
 * spots count as before, in one line plus one button, so it never reads as a full-screen
 * banner on mobile.
 */
export function FirstOrdersBanner({ promo }: { promo: PromoRuntimeState }) {
  if (!promo.active || promo.remainingSpots <= 0) return null;

  const perk = promo.freeIbadanDelivery ? "Free delivery in Ibadan" : "Priority Ibadan dispatch";

  return (
    <section className="section-wrap first-orders-promo-wrap" aria-label="First 20 orders special offer">
      <div className="first-orders-strip promo-reveal">
        <span className="first-orders-strip-tag">
          <Sparkles size={12} aria-hidden="true" /> First {promo.limit} orders
        </span>
        <p className="first-orders-strip-text">
          <strong>{perk}</strong>
          {promo.giftLabel ? ` + ${promo.giftLabel}` : ""}
          <span className="first-orders-strip-meta">
            {" "}
            · {promo.remainingSpots} of {promo.limit} left
          </span>
        </p>
        <Link href="/shop" className="first-orders-strip-cta">
          Claim
        </Link>
      </div>
    </section>
  );
}

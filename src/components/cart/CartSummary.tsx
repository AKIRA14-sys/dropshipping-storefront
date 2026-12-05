"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { lowestFreeShippingThreshold } from "@/lib/shipping";
import { formatPrice } from "@/lib/utils";
import type { CheckoutRuntimeStatus } from "@/types/shipping";

export function CartSummary({
  currencySubtotals,
}: {
  currencySubtotals: { currencyCode: string; amount: number }[];
}) {
  const [runtime, setRuntime] = useState<CheckoutRuntimeStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/shipping/zones")
      .then((res) => (res.ok ? (res.json() as Promise<CheckoutRuntimeStatus>) : null))
      .then((data) => {
        if (!cancelled && data) setRuntime(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const ngnOnly = currencySubtotals.length === 1 && currencySubtotals[0]?.currencyCode === "NGN";
  const ngnSubtotal = ngnOnly ? currencySubtotals[0].amount : 0;
  const freeThreshold =
    runtime && runtime.shippingZones.length > 0 ? lowestFreeShippingThreshold(runtime.shippingZones) : null;
  const remainingForFree =
    freeThreshold !== null && ngnOnly ? Math.max(0, freeThreshold - ngnSubtotal) : null;
  const progressPct =
    freeThreshold && freeThreshold > 0 && ngnOnly
      ? Math.min(100, Math.round((ngnSubtotal / freeThreshold) * 100))
      : 0;

  return (
    <aside className="order-summary">
      <h2>Bag summary</h2>

      {freeThreshold !== null && ngnOnly && (
        <div className="free-shipping-banner" role="status">
          {remainingForFree === 0 ? (
            <p className="free-shipping-unlocked">
              <CheckCircle2 size={15} /> Eligible for free delivery on qualifying zones!
            </p>
          ) : (
            <p>
              Add <strong>{formatPrice(remainingForFree ?? 0, "NGN")}</strong> more to qualify for free
              delivery where available.
            </p>
          )}
          <div className="free-shipping-track" aria-hidden="true">
            <span style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      {currencySubtotals.map((item) => (
        <div className="summary-line" key={item.currencyCode}>
          <span>{currencySubtotals.length > 1 ? `Subtotal (${item.currencyCode})` : "Subtotal"}</span>
          <span>{formatPrice(item.amount, item.currencyCode)}</span>
        </div>
      ))}
      {currencySubtotals.length > 1 && (
        <p className="summary-currency-note">
          Amounts stay in each product's listed currency. No exchange conversion has been applied.
        </p>
      )}
      <div className="summary-line">
        <span>Delivery</span>
        <span>{runtime?.shippingZones.length ? "Calculated by state at checkout" : "Not yet available"}</span>
      </div>
      <div className="summary-note">
        {runtime?.enabled
          ? "Subtotals use live catalog prices. Choose your Nigerian delivery state at checkout for exact delivery fees before paying with Paystack."
          : "Subtotals use current published product prices. Checkout opens automatically once Paystack and shipping zones are configured."}
      </div>
      <Link href="/checkout" className="button button-dark">
        {runtime?.enabled ? "Proceed to checkout" : "Continue to checkout preview"} <ArrowRight size={16} />
      </Link>
    </aside>
  );
}

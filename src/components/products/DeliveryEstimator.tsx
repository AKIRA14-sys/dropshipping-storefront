"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, MapPin, Truck } from "lucide-react";
import { calculateShippingQuote, NIGERIA_STATES } from "@/lib/shipping";
import { formatPrice } from "@/lib/utils";
import type { CheckoutRuntimeStatus } from "@/types/shipping";

const PREFERRED_STATE_KEY = "storefront.preferred-state.v1";

export function DeliveryEstimator({ subtotalNgn }: { subtotalNgn: number }) {
  const [selectedState, setSelectedState] = useState("Lagos");
  const [runtime, setRuntime] = useState<CheckoutRuntimeStatus | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(PREFERRED_STATE_KEY);
      if (saved && (NIGERIA_STATES as readonly string[]).includes(saved)) {
        setSelectedState(saved);
      }
    } catch {
      // ignore storage errors
    }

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

  if (!runtime || runtime.shippingZones.length === 0) return null;

  const quote = calculateShippingQuote(runtime.shippingZones, selectedState, subtotalNgn);

  function handleStateChange(nextState: string) {
    setSelectedState(nextState);
    try {
      window.localStorage.setItem(PREFERRED_STATE_KEY, nextState);
    } catch {
      // ignore storage errors
    }
  }

  return (
    <div className="pdp-delivery-estimator" aria-label="Delivery fee estimator">
      <div className="pdp-delivery-header">
        <span className="pdp-delivery-label">
          <MapPin size={15} aria-hidden="true" /> Estimate delivery to
        </span>
        <select
          aria-label="Select Nigerian delivery state"
          value={selectedState}
          onChange={(event) => handleStateChange(event.target.value)}
        >
          {NIGERIA_STATES.map((stateName) => (
            <option key={stateName} value={stateName}>
              {stateName}
            </option>
          ))}
        </select>
      </div>

      {quote ? (
        <div className="pdp-delivery-quote">
          <div className="pdp-delivery-row">
            <span className="pdp-delivery-zone">
              <Truck size={15} aria-hidden="true" />
              {quote.estimatedWindowLabel ?? "Standard Nationwide Dispatch"}
            </span>
            <strong className={quote.isFreeShipping ? "is-free" : ""}>
              {quote.isFreeShipping ? "FREE Delivery" : formatPrice(quote.feeNgn, "NGN")}
            </strong>
          </div>
          {quote.isFreeShipping ? (
            <p className="pdp-delivery-free-note">
              <CheckCircle2 size={13} aria-hidden="true" /> Qualifies for free shipping to {selectedState}.
            </p>
          ) : (
            quote.freeShippingThresholdNgn !== null && (
              <p className="pdp-delivery-threshold">
                Free delivery to {selectedState} on orders from{" "}
                <strong>{formatPrice(quote.freeShippingThresholdNgn, "NGN")}</strong>.
              </p>
            )
          )}
        </div>
      ) : (
        <p className="pdp-delivery-threshold">Delivery fee confirmed at checkout for {selectedState}.</p>
      )}
    </div>
  );
}

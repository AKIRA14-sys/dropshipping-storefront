import { describe, expect, it } from "vitest";
import {
  calculateShippingQuote,
  formatDeliveryWindow,
  lowestFreeShippingThreshold,
  matchShippingZone,
  normalizeNigerianState,
} from "@/lib/shipping";
import type { ShippingZone } from "@/types/shipping";

const sampleZones: ShippingZone[] = [
  {
    id: "zone-lagos",
    name: "Lagos Express",
    slug: "lagos-express",
    country_code: "NG",
    states: ["Lagos"],
    is_fallback: false,
    fee_ngn: 2500,
    free_shipping_threshold_ngn: 50000,
    estimated_days_min: 1,
    estimated_days_max: 2,
    delivery_note: "Doorstep delivery across Lagos.",
    display_order: 10,
  },
  {
    id: "zone-nationwide",
    name: "Nationwide Standard",
    slug: "nationwide-standard",
    country_code: "NG",
    states: [],
    is_fallback: true,
    fee_ngn: 5500,
    free_shipping_threshold_ngn: 100000,
    estimated_days_min: 3,
    estimated_days_max: 5,
    delivery_note: "Interstate courier.",
    display_order: 100,
  },
];

describe("Shipping calculator & Nigerian state matching", () => {
  it("normalizes Nigerian state names and Abuja / FCT aliases", () => {
    expect(normalizeNigerianState("Lagos State")).toBe("lagos");
    expect(normalizeNigerianState("  Rivers  ")).toBe("rivers");
    expect(normalizeNigerianState("Abuja")).toBe("fct");
    expect(normalizeNigerianState("Federal Capital Territory")).toBe("fct");
    expect(normalizeNigerianState("F.C.T.")).toBe("fct");
  });

  it("matches explicit state zones before fallback zones and rejects non-NG countries", () => {
    expect(matchShippingZone(sampleZones, "Lagos State")?.slug).toBe("lagos-express");
    expect(matchShippingZone(sampleZones, "Rivers")?.slug).toBe("nationwide-standard");
    expect(matchShippingZone(sampleZones, "Lagos", "GH")).toBeNull();
  });

  it("calculates standard fee, remaining amount for free delivery, and unlocked free shipping", () => {
    const standard = calculateShippingQuote(sampleZones, "Lagos", 32000);
    expect(standard).not.toBeNull();
    expect(standard?.feeNgn).toBe(2500);
    expect(standard?.isFreeShipping).toBe(false);
    expect(standard?.amountUntilFreeShippingNgn).toBe(18000);
    expect(standard?.estimatedWindowLabel).toBe("1–2 business days");

    const unlocked = calculateShippingQuote(sampleZones, "Lagos", 50000);
    expect(unlocked?.feeNgn).toBe(0);
    expect(unlocked?.isFreeShipping).toBe(true);
    expect(unlocked?.amountUntilFreeShippingNgn).toBe(0);
  });

  it("formats delivery windows and finds lowest free-shipping threshold", () => {
    expect(formatDeliveryWindow(1, 1)).toBe("1 business day");
    expect(formatDeliveryWindow(2, 4)).toBe("2–4 business days");
    expect(formatDeliveryWindow(null, null)).toBeNull();
    expect(lowestFreeShippingThreshold(sampleZones)).toBe(50000);
  });
});

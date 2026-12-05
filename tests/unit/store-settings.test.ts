import { describe, expect, it } from "vitest";
import {
  calculateOrderPaymentBreakdown,
  DEFAULT_PROMO_RUNTIME,
  DEFAULT_STORE_SETTINGS,
  formatWhatsAppHref,
  isIbadanArea,
  isPodAvailableForLocation,
} from "@/lib/store-settings";

describe("NEXTVO store settings, POD commitment fee subtraction, and First-20 promo logic", () => {
  it("formats Nigerian local WhatsApp numbers into wa.me international deep links", () => {
    const href = formatWhatsAppHref("08079239097", "Hello NEXTVO, I want to order Power Bank");
    expect(href).toBe(
      "https://wa.me/2348079239097?text=Hello%20NEXTVO%2C%20I%20want%20to%20order%20Power%20Bank",
    );
  });

  it("identifies Ibadan areas accurately and restricts ibadan_only POD to Oyo State", () => {
    expect(isIbadanArea("Oyo", "Bodija")).toBe(true);
    expect(isIbadanArea("Oyo", "Ring Road, Ibadan")).toBe(true);
    expect(isIbadanArea("Oyo", "Ogbomoso")).toBe(false);
    expect(isIbadanArea("Lagos", "Ikeja")).toBe(false);

    expect(isPodAvailableForLocation(DEFAULT_STORE_SETTINGS, "Oyo")).toBe(true);
    expect(isPodAvailableForLocation(DEFAULT_STORE_SETTINGS, "Lagos")).toBe(false);
    expect(isPodAvailableForLocation({ ...DEFAULT_STORE_SETTINGS, podCoverage: "nationwide" }, "Lagos")).toBe(
      true,
    );
  });

  it("applies Free Ibadan Delivery + Free Type-C Cable for first 20 orders and subtracts ₦1,500 commitment fee", () => {
    const activePromo = { ...DEFAULT_PROMO_RUNTIME, active: true, remainingSpots: 14 };
    const result = calculateOrderPaymentBreakdown({
      subtotalNgn: 12000,
      baseShippingFeeNgn: 1500,
      stateRegion: "Oyo",
      city: "Challenge, Ibadan",
      paymentPlan: "pay_on_delivery",
      settings: DEFAULT_STORE_SETTINGS,
      promo: activePromo,
    });

    expect(result.promoFreeDeliveryApplied).toBe(true);
    expect(result.shippingFeeNgn).toBe(0);
    expect(result.totalOrderNgn).toBe(12000);
    expect(result.payableNowNgn).toBe(1500);
    expect(result.balanceDueOnDeliveryNgn).toBe(10500);
    expect(result.promoGiftLabel).toBe("Free Type-C Cable Gift");
  });

  it("charges customer-paid delivery fee once First-20 promo stops (order #21+) and subtracts commitment fee", () => {
    const expiredPromo = { ...DEFAULT_PROMO_RUNTIME, active: false, remainingSpots: 0, giftLabel: "" };
    const result = calculateOrderPaymentBreakdown({
      subtotalNgn: 12000,
      baseShippingFeeNgn: 1500,
      stateRegion: "Oyo",
      city: "Bodija, Ibadan",
      paymentPlan: "pay_on_delivery",
      settings: DEFAULT_STORE_SETTINGS,
      promo: expiredPromo,
    });

    expect(result.promoFreeDeliveryApplied).toBe(false);
    expect(result.shippingFeeNgn).toBe(1500);
    expect(result.totalOrderNgn).toBe(13500);
    expect(result.payableNowNgn).toBe(1500);
    expect(result.balanceDueOnDeliveryNgn).toBe(12000);
    expect(result.promoGiftLabel).toBeNull();
  });

  it("uses ₦2,000 commitment fee outside Ibadan when POD is eligible", () => {
    const expiredPromo = { ...DEFAULT_PROMO_RUNTIME, active: false, remainingSpots: 0, giftLabel: "" };
    const result = calculateOrderPaymentBreakdown({
      subtotalNgn: 20000,
      baseShippingFeeNgn: 2500,
      stateRegion: "Oyo",
      city: "Ogbomoso",
      paymentPlan: "pay_on_delivery",
      settings: DEFAULT_STORE_SETTINGS,
      promo: expiredPromo,
    });

    expect(result.isIbadan).toBe(false);
    expect(result.podEligible).toBe(true);
    expect(result.totalOrderNgn).toBe(22500);
    expect(result.payableNowNgn).toBe(2000);
    expect(result.balanceDueOnDeliveryNgn).toBe(20500);
  });
});

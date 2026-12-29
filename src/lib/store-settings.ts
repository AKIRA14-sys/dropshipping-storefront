import { normalizeNigerianState } from "@/lib/shipping";
import type { PaymentPlan, PromoRuntimeState, StoreReview, StoreSettings } from "@/types/store-settings";

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  ownerName: "Akira",
  storeLocation: "Ring Road / Challenge, Ibadan, Oyo State",
  whatsappNumber: "08079239097",
  workingHours: "Mon–Sat, 8:00 AM – 7:00 PM (Fast human reply on WhatsApp)",
  podEnabled: true,
  podCoverage: "ibadan_only",
  commitmentFeeIbadanNgn: 1500,
  commitmentFeeOutsideNgn: 2000,
  ibadanDeliveryFeeNgn: 1500,
  ibadanCutoffHour: 12,
  ibadanSameDayNote: "Order before 12:00 PM for same-day Ibadan delivery; after 12:00 PM arrives next day.",
  outsideIbadanDeliveryNote: "2–3 business days delivery outside Ibadan.",
  returnWindowDaysMin: 3,
  returnWindowDaysMax: 5,
  returnPolicySummary:
    "If an item does not work or arrives faulty, message NEXTVO on WhatsApp within 3–5 days with a short video of the fault for fast return or replacement.",
  firstOrdersPromoEnabled: true,
  firstOrdersPromoLimit: 20,
  firstOrdersFreeIbadanDelivery: true,
  firstOrdersGiftLabel: "Free Type-C Cable Gift",
  preDispatchVideoEnabled: true,
  inspectBeforeBalanceEnabled: true,
  aiAssistantEnabled: true,
  aiAssistantName: "NEZUKO",
  aiBirthdayEnabled: true,
  aiBirthdayDiscountNgn: 1000,
  aiBirthdayMinOrderNgn: 10000,
  aiBirthdayWindowDays: 7,
};

export const DEFAULT_STORE_REVIEWS: StoreReview[] = [1, 2, 3, 4, 5].map((slotNumber) => ({
  id: `placeholder-slot-${slotNumber}`,
  slotNumber,
  isPlaceholder: true,
  customerName: "[Customer Name]",
  customerLocation: "Ibadan / Nigeria",
  customerPhotoUrl: null,
  rating: 5,
  reviewText: "[Review Text]",
  verifiedPurchase: false,
}));

export const DEFAULT_PROMO_RUNTIME: PromoRuntimeState = {
  active: true,
  confirmedOrdersCount: 0,
  remainingSpots: 20,
  limit: 20,
  freeIbadanDelivery: true,
  giftLabel: "Free Type-C Cable Gift",
};

const IBADAN_AREAS = new Set([
  "ibadan",
  "bodija",
  "challenge",
  "ring road",
  "agodi",
  "ui",
  "akobo",
  "mokola",
  "apata",
  "oluyole",
  "dugbe",
  "iwo road",
  "moniya",
  "ojoo",
  "sango",
  "eleyele",
  "bashorun",
  "felele",
  "jericho",
  "alakia",
  "samonda",
  "orogun",
]);

export function normalizeWhatsAppDigits(rawNumber: string): string {
  const digits = rawNumber.replace(/\D+/g, "");
  if (!digits) return "2348079239097";
  if (digits.startsWith("234")) return digits;
  if (digits.startsWith("0") && digits.length === 11) return `234${digits.slice(1)}`;
  return digits;
}

export function formatWhatsAppHref(whatsappNumber: string, message: string): string {
  const intl = normalizeWhatsAppDigits(whatsappNumber);
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

export function isOyoState(stateRegion: string): boolean {
  return normalizeNigerianState(stateRegion) === "oyo";
}

export function isIbadanArea(stateRegion: string, city = "", address = ""): boolean {
  if (!isOyoState(stateRegion)) return false;
  const normalizedCity = city.trim().toLowerCase();
  const normalizedAddress = address.trim().toLowerCase();
  if (!normalizedCity && !normalizedAddress) return true;
  if (normalizedCity.includes("ibadan") || normalizedAddress.includes("ibadan")) return true;
  return IBADAN_AREAS.has(normalizedCity);
}

export function isPodAvailableForLocation(settings: StoreSettings, stateRegion: string): boolean {
  if (!settings.podEnabled) return false;
  if (settings.podCoverage === "nationwide") return true;
  return isOyoState(stateRegion);
}

/**
 * Client-side mirror of the checkout totals. `baseShippingFeeNgn` must be the
 * delivery fee of the parcel charged at this checkout only (the in-stock parcel
 * for mixed carts). Pre-order local delivery is deferred and must be computed
 * separately on the pre-order subtotal; it is never added to `totalOrderNgn`.
 */
export function calculateOrderPaymentBreakdown(params: {
  subtotalNgn: number;
  baseShippingFeeNgn: number;
  stateRegion: string;
  city?: string;
  address?: string;
  paymentPlan: PaymentPlan;
  settings: StoreSettings;
  promo: PromoRuntimeState;
}): {
  shippingFeeNgn: number;
  promoFreeDeliveryApplied: boolean;
  promoGiftLabel: string | null;
  totalOrderNgn: number;
  commitmentFeeNgn: number;
  payableNowNgn: number;
  balanceDueOnDeliveryNgn: number;
  isIbadan: boolean;
  podEligible: boolean;
} {
  const isIbadan = isIbadanArea(params.stateRegion, params.city, params.address);
  const podEligible = isPodAvailableForLocation(params.settings, params.stateRegion);

  const promoFreeDeliveryApplied = Boolean(
    params.promo.active && params.promo.freeIbadanDelivery && isIbadan,
  );
  const promoGiftLabel = params.promo.active && params.promo.giftLabel ? params.promo.giftLabel : null;

  const effectiveShipping = promoFreeDeliveryApplied
    ? 0
    : isIbadan && params.baseShippingFeeNgn > 0
      ? params.settings.ibadanDeliveryFeeNgn || params.baseShippingFeeNgn
      : Math.max(0, params.baseShippingFeeNgn);

  const totalOrderNgn = Math.max(0, Math.round((params.subtotalNgn + effectiveShipping) * 100) / 100);

  if (params.paymentPlan === "pay_on_delivery" && podEligible) {
    const rawCommitment = isIbadan
      ? params.settings.commitmentFeeIbadanNgn
      : params.settings.commitmentFeeOutsideNgn;
    const commitmentFeeNgn = Math.min(Math.max(0, rawCommitment), totalOrderNgn);
    const balanceDueOnDeliveryNgn = Math.max(0, Math.round((totalOrderNgn - commitmentFeeNgn) * 100) / 100);
    return {
      shippingFeeNgn: effectiveShipping,
      promoFreeDeliveryApplied,
      promoGiftLabel,
      totalOrderNgn,
      commitmentFeeNgn,
      payableNowNgn: commitmentFeeNgn,
      balanceDueOnDeliveryNgn,
      isIbadan,
      podEligible,
    };
  }

  return {
    shippingFeeNgn: effectiveShipping,
    promoFreeDeliveryApplied,
    promoGiftLabel,
    totalOrderNgn,
    commitmentFeeNgn: 0,
    payableNowNgn: totalOrderNgn,
    balanceDueOnDeliveryNgn: 0,
    isIbadan,
    podEligible,
  };
}

import type { ShippingQuote, ShippingZone } from "@/types/shipping";

export const NIGERIA_STATES = [
  "Abia",
  "Adamawa",
  "Akwa Ibom",
  "Anambra",
  "Bauchi",
  "Bayelsa",
  "Benue",
  "Borno",
  "Cross River",
  "Delta",
  "Ebonyi",
  "Edo",
  "Ekiti",
  "Enugu",
  "FCT - Abuja",
  "Gombe",
  "Imo",
  "Jigawa",
  "Kaduna",
  "Kano",
  "Katsina",
  "Kebbi",
  "Kogi",
  "Kwara",
  "Lagos",
  "Nasarawa",
  "Niger",
  "Ogun",
  "Ondo",
  "Osun",
  "Oyo",
  "Plateau",
  "Rivers",
  "Sokoto",
  "Taraba",
  "Yobe",
  "Zamfara",
] as const;

const FCT_ALIASES = new Set([
  "fct",
  "f c t",
  "abuja",
  "fct abuja",
  "f c t abuja",
  "fct - abuja",
  "federal capital territory",
]);

export function normalizeNigerianState(raw: string): string {
  const withoutSuffix = raw
    .trim()
    .toLowerCase()
    .replace(/\s+state$/, "");
  if (FCT_ALIASES.has(withoutSuffix)) return "fct";
  const cleaned = withoutSuffix.replace(/[^a-z0-9]+/g, " ").trim();
  return FCT_ALIASES.has(cleaned) ? "fct" : cleaned;
}

export function formatDeliveryWindow(
  minDays: number | null | undefined,
  maxDays: number | null | undefined,
): string | null {
  if (minDays === null || minDays === undefined) return null;
  if (maxDays === null || maxDays === undefined || maxDays === minDays) {
    return minDays === 0 ? "Same-day dispatch" : `${minDays} business day${minDays === 1 ? "" : "s"}`;
  }
  return `${minDays}–${maxDays} business days`;
}

export function matchShippingZone(
  zones: ShippingZone[],
  stateRegion: string,
  countryCode = "NG",
): ShippingZone | null {
  const normalizedCountry = countryCode.trim().toUpperCase();
  const normalizedState = normalizeNigerianState(stateRegion);
  if (!normalizedState) return null;

  const countryZones = [...zones]
    .filter((zone) => zone.country_code.toUpperCase() === normalizedCountry)
    .sort((a, b) => a.display_order - b.display_order);

  const explicit = countryZones.find(
    (zone) =>
      !zone.is_fallback &&
      zone.states.some((candidate) => normalizeNigerianState(candidate) === normalizedState),
  );
  if (explicit) return explicit;

  return countryZones.find((zone) => zone.is_fallback) ?? null;
}

export function calculateShippingQuote(
  zones: ShippingZone[],
  stateRegion: string,
  subtotalNgn: number,
  countryCode = "NG",
): ShippingQuote | null {
  const zone = matchShippingZone(zones, stateRegion, countryCode);
  if (!zone) return null;

  const safeSubtotal = Math.max(0, subtotalNgn);
  const threshold = zone.free_shipping_threshold_ngn;
  const isFreeShipping = threshold !== null && safeSubtotal >= threshold;
  const feeNgn = isFreeShipping ? 0 : zone.fee_ngn;
  const amountUntilFreeShippingNgn =
    threshold !== null && safeSubtotal < threshold
      ? Math.max(0, Math.round((threshold - safeSubtotal) * 100) / 100)
      : 0;

  return {
    zone,
    feeNgn,
    isFreeShipping,
    freeShippingThresholdNgn: threshold,
    amountUntilFreeShippingNgn,
    estimatedWindowLabel: formatDeliveryWindow(zone.estimated_days_min, zone.estimated_days_max),
  };
}

export function lowestFreeShippingThreshold(zones: ShippingZone[]): number | null {
  const thresholds = zones
    .map((zone) => zone.free_shipping_threshold_ngn)
    .filter((value): value is number => value !== null && value > 0);
  return thresholds.length ? Math.min(...thresholds) : null;
}

/**
 * Per-parcel delivery quotes. In-stock items are charged in the checkout total.
 * Pre-order items are quoted for display only: their local delivery fee is
 * payable when the order reaches NEXTVO, so it is never added to the total here.
 */
export function splitCheckoutDeliveryQuotes(
  zones: ShippingZone[],
  stateRegion: string,
  inStockSubtotalNgn: number,
  preOrderSubtotalNgn: number,
  countryCode = "NG",
): { inStockQuote: ShippingQuote | null; preOrderQuote: ShippingQuote | null } {
  return {
    inStockQuote:
      inStockSubtotalNgn > 0 ? calculateShippingQuote(zones, stateRegion, inStockSubtotalNgn, countryCode) : null,
    preOrderQuote:
      preOrderSubtotalNgn > 0 ? calculateShippingQuote(zones, stateRegion, preOrderSubtotalNgn, countryCode) : null,
  };
}

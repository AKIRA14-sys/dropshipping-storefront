import type { PromoRuntimeState, StoreSettings } from "@/types/store-settings";

export interface ShippingZone {
  id: string;
  slug: string;
  name: string;
  country_code: string;
  states: string[];
  is_fallback: boolean;
  fee_ngn: number;
  free_shipping_threshold_ngn: number | null;
  estimated_days_min: number | null;
  estimated_days_max: number | null;
  delivery_note: string;
  display_order: number;
}

export interface ShippingQuote {
  zone: ShippingZone;
  feeNgn: number;
  isFreeShipping: boolean;
  freeShippingThresholdNgn: number | null;
  amountUntilFreeShippingNgn: number;
  estimatedWindowLabel: string | null;
}

export interface CheckoutRuntimeStatus {
  enabled: boolean;
  currencyCode: "NGN";
  shippingZones: ShippingZone[];
  storeSettings?: StoreSettings;
  promo?: PromoRuntimeState;
}

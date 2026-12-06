export type PodCoverage = "ibadan_only" | "nationwide";
export type PaymentPlan = "pay_now" | "pay_on_delivery";

export interface StoreSettings {
  ownerName: string;
  storeLocation: string;
  whatsappNumber: string;
  workingHours: string;
  podEnabled: boolean;
  podCoverage: PodCoverage;
  commitmentFeeIbadanNgn: number;
  commitmentFeeOutsideNgn: number;
  ibadanDeliveryFeeNgn: number;
  ibadanCutoffHour: number;
  ibadanSameDayNote: string;
  outsideIbadanDeliveryNote: string;
  returnWindowDaysMin: number;
  returnWindowDaysMax: number;
  returnPolicySummary: string;
  firstOrdersPromoEnabled: boolean;
  firstOrdersPromoLimit: number;
  firstOrdersFreeIbadanDelivery: boolean;
  firstOrdersGiftLabel: string;
  preDispatchVideoEnabled: boolean;
  inspectBeforeBalanceEnabled: boolean;
  aiAssistantEnabled: boolean;
  aiAssistantName: string;
  aiBirthdayEnabled: boolean;
  aiBirthdayDiscountNgn: number;
  aiBirthdayMinOrderNgn: number;
  aiBirthdayWindowDays: number;
}

export interface PromoRuntimeState {
  active: boolean;
  confirmedOrdersCount: number;
  remainingSpots: number;
  limit: number;
  freeIbadanDelivery: boolean;
  giftLabel: string;
}

export interface StoreReview {
  id: string;
  slotNumber: number;
  isPlaceholder: boolean;
  customerName: string;
  customerLocation: string;
  customerPhotoUrl: string | null;
  rating: number;
  reviewText: string;
  verifiedPurchase: boolean;
}

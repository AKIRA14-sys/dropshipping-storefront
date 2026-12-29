export type AiAgeBand = "under_18" | "18_24" | "25_34" | "35_44" | "45_plus" | "unspecified";
export type AiBudgetBand = "under_10k" | "10k_30k" | "30k_60k" | "60k_plus" | "any";
export type AiMessageKind = "birthday" | "restock" | "price_drop" | "win_back" | "promo";

export interface AiProfile {
  id: string;
  deviceToken: string;
  displayName: string;
  birthDay: number | null;
  birthMonth: number | null;
  birthYear: number | null;
  ageBand: AiAgeBand | null;
  stateRegion: string;
  city: string;
  budgetBand: AiBudgetBand | null;
  interestCategories: string[];
  marketingConsent: boolean;
  onboarded: boolean;
  lastActiveAt: string;
}

export interface AiMessage {
  id: string;
  kind: AiMessageKind;
  title: string;
  body: string;
  productSlugs: string[];
  ctaHref: string;
  readAt: string | null;
  createdAt: string;
}

export interface AiCredit {
  id: string;
  kind: "birthday" | "goodwill";
  amountNgn: number;
  minOrderNgn: number;
  validFrom: string;
  validUntil: string;
  redeemed: boolean;
}

export interface AiProductCard {
  id: string;
  slug: string;
  name: string;
  priceNgn: number;
  compareAtNgn: number | null;
  imageUrl: string | null;
  /** Purchasable now: physical stock or a valid pre-order, not a stock count. */
  inStock: boolean;
  categoryName: string;
  variantId: string | null;
}

export interface AiChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AiChatReply {
  reply: string;
  products: AiProductCard[];
  handoff: boolean;
  source: "model" | "local";
  messages: AiMessage[];
  credit: AiCredit | null;
  prompt: string;
}

export interface AiSettings {
  enabled: boolean;
  assistantName: string;
  profileEnabled: boolean;
  collectBirthday: boolean;
  birthYearRequired: boolean;
  memoryDays: number;
  messagesEnabled: boolean;
  messagesMaxPerWeek: number;
  quietStartHour: number;
  quietEndHour: number;
  birthdayEnabled: boolean;
  birthdayDiscountNgn: number;
  birthdayMinOrderNgn: number;
  birthdayWindowDays: number;
  faqNotes: string;
}

export const AI_AGE_BANDS: { value: AiAgeBand; label: string }[] = [
  { value: "under_18", label: "Under 18" },
  { value: "18_24", label: "18–24" },
  { value: "25_34", label: "25–34" },
  { value: "35_44", label: "35–44" },
  { value: "45_plus", label: "45+" },
  { value: "unspecified", label: "Prefer not to say" },
];

export const AI_BUDGET_BANDS: { value: AiBudgetBand; label: string }[] = [
  { value: "under_10k", label: "Under ₦10k" },
  { value: "10k_30k", label: "₦10k–₦30k" },
  { value: "30k_60k", label: "₦30k–₦60k" },
  { value: "60k_plus", label: "Above ₦60k" },
  { value: "any", label: "Any budget" },
];

export const AI_BUDGET_RANGES: Record<AiBudgetBand, { min: number; max: number }> = {
  under_10k: { min: 0, max: 10000 },
  "10k_30k": { min: 0, max: 30000 },
  "30k_60k": { min: 0, max: 60000 },
  "60k_plus": { min: 0, max: Number.MAX_SAFE_INTEGER },
  any: { min: 0, max: Number.MAX_SAFE_INTEGER },
};

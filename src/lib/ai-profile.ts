import type { AiAgeBand, AiBudgetBand, AiSettings } from "@/types/ai-assistant";
import type { StoreSettings } from "@/types/store-settings";

const AGE_BANDS: AiAgeBand[] = ["under_18", "18_24", "25_34", "35_44", "45_plus", "unspecified"];
const BUDGET_BANDS: AiBudgetBand[] = ["under_10k", "10k_30k", "30k_60k", "60k_plus", "any"];

export { AGE_BANDS, BUDGET_BANDS };

const NON_NAME_WORDS = new Set([
  "who",
  "what",
  "you",
  "u",
  "me",
  "hi",
  "hello",
  "hey",
  "ok",
  "okay",
  "yes",
  "no",
  "bot",
  "ai",
  "admin",
  "customer",
  "user",
  "guest",
  "test",
  "there",
  "please",
  "thanks",
  "abeg",
]);

export function isPlausibleName(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const words = trimmed.split(/\s+/);
  if (words.length > 4) return false;
  if (NON_NAME_WORDS.has(words[0].toLowerCase())) return false;
  return true;
}

export function settingsFromStore(settings: StoreSettings, row?: Record<string, unknown> | null): AiSettings {
  const source = row ?? {};
  const num = (value: unknown, fallback: number) =>
    value === null || value === undefined || Number.isNaN(Number(value)) ? fallback : Number(value);
  return {
    enabled: typeof source.ai_assistant_enabled === "boolean" ? source.ai_assistant_enabled : true,
    assistantName:
      typeof source.ai_assistant_name === "string" && source.ai_assistant_name.trim()
        ? source.ai_assistant_name.trim()
        : "NEZUKO",
    profileEnabled: typeof source.ai_profile_enabled === "boolean" ? source.ai_profile_enabled : true,
    collectBirthday: typeof source.ai_collect_birthday === "boolean" ? source.ai_collect_birthday : true,
    birthYearRequired:
      typeof source.ai_birth_year_required === "boolean" ? source.ai_birth_year_required : false,
    memoryDays: num(source.ai_memory_days, 30),
    messagesEnabled: typeof source.ai_messages_enabled === "boolean" ? source.ai_messages_enabled : true,
    messagesMaxPerWeek: num(source.ai_messages_max_per_week, 2),
    quietStartHour: num(source.ai_message_quiet_start_hour, 20),
    quietEndHour: num(source.ai_message_quiet_end_hour, 8),
    birthdayEnabled: typeof source.ai_birthday_enabled === "boolean" ? source.ai_birthday_enabled : true,
    birthdayDiscountNgn: num(source.ai_birthday_discount_ngn, 1000),
    birthdayMinOrderNgn: num(source.ai_birthday_min_order_ngn, 10000),
    birthdayWindowDays: num(source.ai_birthday_window_days, 7),
    faqNotes: typeof source.ai_faq_notes === "string" ? source.ai_faq_notes : "",
  };
}

export function sanitizeProfilePatch(input: unknown): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (!input || typeof input !== "object") return patch;
  const body = input as Record<string, unknown>;
  const now = new Date().toISOString();

  if (typeof body.displayName === "string") {
    // Letters, spaces, apostrophes and hyphens only, and never an obvious
    // non-name — NEZUKO must not end up addressing a shopper as "Zenitsu"
    // because they typed a sentence into the name field.
    const cleaned = body.displayName
      .replace(/[^\p{L}\s'-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
    patch.display_name = isPlausibleName(cleaned) ? cleaned : "";
  }
  if (body.birthDay === null) patch.birth_day = null;
  else if (typeof body.birthDay === "number" && Number.isInteger(body.birthDay))
    patch.birth_day = body.birthDay;
  if (body.birthMonth === null) patch.birth_month = null;
  else if (typeof body.birthMonth === "number" && Number.isInteger(body.birthMonth))
    patch.birth_month = body.birthMonth;
  if (body.birthYear === null) patch.birth_year = null;
  else if (typeof body.birthYear === "number" && Number.isInteger(body.birthYear))
    patch.birth_year = body.birthYear;

  if (typeof body.ageBand === "string" && AGE_BANDS.includes(body.ageBand as AiAgeBand)) {
    patch.age_band = body.ageBand;
  }
  if (typeof body.budgetBand === "string" && BUDGET_BANDS.includes(body.budgetBand as AiBudgetBand)) {
    patch.budget_band = body.budgetBand;
  }
  if (typeof body.stateRegion === "string") {
    patch.state_region = body.stateRegion.replace(/\s+/g, " ").trim().slice(0, 60);
  }
  if (typeof body.city === "string") patch.city = body.city.replace(/\s+/g, " ").trim().slice(0, 60);
  if (Array.isArray(body.interestCategories)) {
    patch.interest_categories = body.interestCategories
      .filter((item): item is string => typeof item === "string" && item.length <= 60)
      .slice(0, 12);
  }
  if (typeof body.marketingConsent === "boolean") {
    patch.marketing_consent = body.marketingConsent;
    patch.marketing_consent_at = body.marketingConsent ? now : null;
  }
  patch.updated_at = now;
  patch.last_active_at = now;
  return patch;
}

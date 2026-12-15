import "server-only";
import { deleteVoiceSessionsFor } from "@/lib/assistant-analytics";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { AGE_BANDS, BUDGET_BANDS } from "@/lib/ai-profile";
import { isAssistantModelConfigured } from "@/lib/ai-provider";
import type {
  AiAgeBand,
  AiBudgetBand,
  AiCredit,
  AiMessage,
  AiMessageKind,
  AiProfile,
  AiSettings,
} from "@/types/ai-assistant";

export const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;

interface ProfileRow {
  id: string;
  device_token: string;
  display_name: string | null;
  birth_day: number | null;
  birth_month: number | null;
  birth_year: number | null;
  age_band: string | null;
  state_region: string | null;
  city: string | null;
  budget_band: string | null;
  interest_categories: string[] | null;
  marketing_consent: boolean | null;
  last_active_at: string | null;
}

export async function getAiSettingsRaw(): Promise<Record<string, unknown> | null> {
  const admin = getSupabaseAdminClient();
  if (!admin) return null;
  const { data, error } = await admin.from("store_settings").select("*").eq("id", "default").maybeSingle();
  if (error || !data) return null;
  return data as Record<string, unknown>;
}

export function mapProfileRow(row: ProfileRow): AiProfile {
  return {
    id: row.id,
    deviceToken: row.device_token,
    displayName: row.display_name?.trim() ?? "",
    birthDay: row.birth_day ?? null,
    birthMonth: row.birth_month ?? null,
    birthYear: row.birth_year ?? null,
    ageBand: AGE_BANDS.includes(row.age_band as AiAgeBand) ? (row.age_band as AiAgeBand) : null,
    stateRegion: row.state_region?.trim() ?? "",
    city: row.city?.trim() ?? "",
    budgetBand: BUDGET_BANDS.includes(row.budget_band as AiBudgetBand)
      ? (row.budget_band as AiBudgetBand)
      : null,
    interestCategories: Array.isArray(row.interest_categories)
      ? row.interest_categories.filter((item): item is string => typeof item === "string").slice(0, 12)
      : [],
    marketingConsent: row.marketing_consent === true,
    onboarded:
      Boolean(row.display_name?.trim()) ||
      Boolean(row.birth_day && row.birth_month) ||
      (Array.isArray(row.interest_categories) && row.interest_categories.length > 0),
    lastActiveAt: row.last_active_at ?? new Date().toISOString(),
  };
}

export async function findOrCreateProfile(params: {
  deviceToken: string;
  userId?: string | null;
}): Promise<AiProfile | null> {
  if (!DEVICE_TOKEN_PATTERN.test(params.deviceToken)) return null;
  const admin = getSupabaseAdminClient();
  if (!admin) return null;

  const { data: existing } = await admin
    .from("ai_customer_profiles")
    .select("*")
    .eq("device_token", params.deviceToken)
    .maybeSingle();

  if (existing) {
    const profile = mapProfileRow(existing as ProfileRow);
    // Attach the account once the shopper signs in, so the profile survives a
    // device change without ever requiring an account.
    if (params.userId && !(existing as { user_id?: string | null }).user_id) {
      await admin
        .from("ai_customer_profiles")
        .update({ user_id: params.userId, updated_at: new Date().toISOString() })
        .eq("id", profile.id);
    }
    return profile;
  }

  const { data: created, error } = await admin
    .from("ai_customer_profiles")
    .insert({
      device_token: params.deviceToken,
      user_id: params.userId ?? null,
      interest_categories: [],
    })
    .select("*")
    .single();

  if (error || !created) return null;
  return mapProfileRow(created as ProfileRow);
}

export async function updateProfile(profileId: string, patch: Record<string, unknown>): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (!admin || !Object.keys(patch).length) return false;
  const { error } = await admin.from("ai_customer_profiles").update(patch).eq("id", profileId);
  return !error;
}

export async function deleteProfile(profileId: string, deviceToken?: string | null): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  // Forget Me also removes the customer's voice-session analytics rows. The
  // analytics table may be absent (migration 013 is not applied by default),
  // so this cleanup is best-effort and must never block profile deletion.
  await deleteVoiceSessionsFor(profileId, deviceToken);
  const { error } = await admin.from("ai_customer_profiles").delete().eq("id", profileId);
  return !error;
}

export async function touchProfile(profileId: string): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  await admin
    .from("ai_customer_profiles")
    .update({ last_active_at: new Date().toISOString() })
    .eq("id", profileId);
}

export async function loadRecentTurns(
  profileId: string,
  limit = 10,
): Promise<{ role: "user" | "assistant"; content: string }[]> {
  const admin = getSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("ai_chat_messages")
    .select("role,content,created_at")
    .eq("profile_id", profileId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (!data) return [];
  return data
    .reverse()
    .filter(
      (row): row is { role: "user" | "assistant"; content: string; created_at: string } =>
        row.role === "user" || row.role === "assistant",
    )
    .map((row) => ({ role: row.role, content: String(row.content) }));
}

export async function saveTurn(
  profileId: string,
  role: "user" | "assistant",
  content: string,
): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  await admin.from("ai_chat_messages").insert({
    profile_id: profileId,
    role,
    content: content.slice(0, 4000),
  });
}

function mapMessageRow(row: Record<string, unknown>): AiMessage {
  return {
    id: String(row.id),
    kind: (["birthday", "restock", "price_drop", "win_back", "promo"].includes(String(row.kind))
      ? String(row.kind)
      : "promo") as AiMessageKind,
    title: String(row.title ?? ""),
    body: String(row.body ?? ""),
    productSlugs: Array.isArray(row.product_slugs)
      ? row.product_slugs.filter((item): item is string => typeof item === "string")
      : [],
    ctaHref: typeof row.cta_href === "string" ? row.cta_href : "",
    readAt: typeof row.read_at === "string" ? row.read_at : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

export async function listMessages(profileId: string, limit = 20): Promise<AiMessage[]> {
  const admin = getSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("ai_customer_messages")
    .select("id,kind,title,body,product_slugs,cta_href,read_at,created_at")
    .eq("profile_id", profileId)
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []).map((row) => mapMessageRow(row as Record<string, unknown>));
}

export async function markMessageRead(profileId: string, messageId: string): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  const { error } = await admin
    .from("ai_customer_messages")
    .update({ read_at: new Date().toISOString() })
    .eq("id", messageId)
    .eq("profile_id", profileId)
    .is("read_at", null);
  return !error;
}

export async function loadActiveCredit(profileId: string): Promise<AiCredit | null> {
  const admin = getSupabaseAdminClient();
  if (!admin) return null;
  const pad = (value: number) => String(value).padStart(2, "0");
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  const { data } = await admin
    .from("customer_credits")
    .select("id,kind,amount_ngn,min_order_ngn,valid_from,valid_until,redeemed_at")
    .eq("profile_id", profileId)
    .is("redeemed_at", null)
    .lte("valid_from", today)
    .gte("valid_until", today)
    .order("amount_ngn", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!data) return null;
  return {
    id: String(data.id),
    kind: data.kind === "goodwill" ? "goodwill" : "birthday",
    amountNgn: Number(data.amount_ngn),
    minOrderNgn: Number(data.min_order_ngn),
    validFrom: String(data.valid_from),
    validUntil: String(data.valid_until),
    redeemed: Boolean(data.redeemed_at),
  };
}

/** Creates the single birthday credit for this calendar year when eligible. */
export async function ensureBirthdayCredit(
  profile: AiProfile,
  ai: AiSettings,
): Promise<{ credit: AiCredit | null; created: boolean }> {
  const admin = getSupabaseAdminClient();
  if (!admin || !ai.birthdayEnabled || !profile.birthDay || !profile.birthMonth) {
    return { credit: null, created: false };
  }

  const existing = await loadActiveCredit(profile.id);
  if (existing) return { credit: existing, created: false };

  const { birthdayCreditWindow, isBirthdayWindow } = await import("@/lib/ai-assistant");
  if (!isBirthdayWindow(profile.birthMonth, profile.birthDay, ai.birthdayWindowDays)) {
    return { credit: null, created: false };
  }

  const window = birthdayCreditWindow(profile.birthMonth, profile.birthDay);
  const { data, error } = await admin
    .from("customer_credits")
    .insert({
      profile_id: profile.id,
      kind: "birthday",
      amount_ngn: ai.birthdayDiscountNgn,
      min_order_ngn: ai.birthdayMinOrderNgn,
      valid_from: window.validFrom,
      valid_until: window.validUntil,
    })
    .select("id,kind,amount_ngn,min_order_ngn,valid_from,valid_until,redeemed_at")
    .maybeSingle();

  if (error || !data) return { credit: null, created: false };
  return {
    credit: {
      id: String(data.id),
      kind: "birthday",
      amountNgn: Number(data.amount_ngn),
      minOrderNgn: Number(data.min_order_ngn),
      validFrom: String(data.valid_from),
      validUntil: String(data.valid_until),
      redeemed: false,
    },
    created: true,
  };
}

/** Queues the birthday greeting once per window. */
export async function ensureBirthdayMessage(
  profile: AiProfile,
  ai: AiSettings,
  greeting: string,
): Promise<AiMessage | null> {
  const admin = getSupabaseAdminClient();
  if (!admin || !ai.messagesEnabled || !ai.birthdayEnabled) return null;
  if (!profile.birthDay || !profile.birthMonth) return null;

  const { isBirthdayWindow } = await import("@/lib/ai-assistant");
  if (!isBirthdayWindow(profile.birthMonth, profile.birthDay, ai.birthdayWindowDays)) return null;

  const since = new Date(Date.now() - 300 * 86_400_000).toISOString();
  const { data: recent } = await admin
    .from("ai_customer_messages")
    .select("id,created_at")
    .eq("profile_id", profile.id)
    .eq("kind", "birthday")
    .gte("created_at", since)
    .limit(1)
    .maybeSingle();
  if (recent) return null;

  const { data, error } = await admin
    .from("ai_customer_messages")
    .insert({
      profile_id: profile.id,
      kind: "birthday",
      title: "Happy birthday from NEXTVO 🎂",
      body: greeting.slice(0, 600),
      cta_href: "/",
    })
    .select("id,kind,title,body,product_slugs,cta_href,read_at,created_at")
    .maybeSingle();

  if (error || !data) return null;
  return mapMessageRow(data as Record<string, unknown>);
}

export async function weeklyMessageCount(profileId: string): Promise<number> {
  const admin = getSupabaseAdminClient();
  if (!admin) return 0;
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { count } = await admin
    .from("ai_customer_messages")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", profileId)
    .neq("kind", "birthday")
    .gte("created_at", since);
  return count ?? 0;
}

export function isQuietHour(ai: AiSettings, now = new Date()): boolean {
  const hour = now.getHours();
  if (ai.quietStartHour === ai.quietEndHour) return false;
  if (ai.quietStartHour < ai.quietEndHour) {
    return hour >= ai.quietStartHour && hour < ai.quietEndHour;
  }
  return hour >= ai.quietStartHour || hour < ai.quietEndHour;
}

export { isAssistantModelConfigured };

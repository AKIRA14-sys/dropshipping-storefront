import "server-only";
import type { AiCredit, AiMessage, AiProfile } from "@/types/ai-assistant";
import { mapProfileRow } from "@/lib/ai-profile-server";

/**
 * In-memory store used only when Supabase is not configured (local preview and
 * demo builds). In production every read and write goes to Postgres, so nothing
 * here is ever reachable with real customer data.
 */
interface DemoProfile extends AiProfile {
  userId: string | null;
  messages: AiMessage[];
  credits: AiCredit[];
  turns: { role: "user" | "assistant"; content: string }[];
}

const profiles = new Map<string, DemoProfile>();

export function demoFindOrCreate(deviceToken: string, userId?: string | null): AiProfile {
  const existing = profiles.get(deviceToken);
  if (existing) {
    if (userId && !existing.userId) existing.userId = userId;
    return { ...existing };
  }
  const created: DemoProfile = {
    ...mapProfileRow({
      id: `demo-${deviceToken.slice(0, 12)}`,
      device_token: deviceToken,
      display_name: "",
      birth_day: null,
      birth_month: null,
      birth_year: null,
      age_band: null,
      state_region: "",
      city: "",
      budget_band: null,
      interest_categories: [],
      marketing_consent: false,
      last_active_at: new Date().toISOString(),
    }),
    userId: userId ?? null,
    messages: [],
    credits: [],
    turns: [],
  };
  profiles.set(deviceToken, created);
  return { ...created };
}

export function demoUpdate(deviceToken: string, patch: Record<string, unknown>): AiProfile | null {
  const profile = profiles.get(deviceToken);
  if (!profile) return null;
  const mapping: Record<string, keyof AiProfile> = {
    display_name: "displayName",
    birth_day: "birthDay",
    birth_month: "birthMonth",
    birth_year: "birthYear",
    age_band: "ageBand",
    state_region: "stateRegion",
    city: "city",
    budget_band: "budgetBand",
    interest_categories: "interestCategories",
    marketing_consent: "marketingConsent",
  };
  for (const [column, field] of Object.entries(mapping)) {
    if (column in patch) {
      (profile as unknown as Record<string, unknown>)[field] = patch[column];
    }
  }
  profile.onboarded =
    Boolean(profile.displayName) ||
    Boolean(profile.birthDay && profile.birthMonth) ||
    profile.interestCategories.length > 0;
  return { ...profile };
}

export function demoDelete(deviceToken: string): boolean {
  return profiles.delete(deviceToken);
}

export function demoSaveTurn(deviceToken: string, role: "user" | "assistant", content: string): void {
  const profile = profiles.get(deviceToken);
  if (!profile) return;
  profile.turns.push({ role, content });
  profile.turns = profile.turns.slice(-20);
}

export function demoRecentTurns(deviceToken: string) {
  return profiles.get(deviceToken)?.turns.slice(-8) ?? [];
}

export function demoMessages(deviceToken: string): AiMessage[] {
  return [...(profiles.get(deviceToken)?.messages ?? [])].reverse();
}

export function demoAddMessage(deviceToken: string, message: AiMessage): AiMessage {
  const profile = profiles.get(deviceToken);
  if (profile) profile.messages.push(message);
  return message;
}

export function demoMarkRead(deviceToken: string, messageId: string): boolean {
  const profile = profiles.get(deviceToken);
  const message = profile?.messages.find((entry) => entry.id === messageId);
  if (!message) return false;
  message.readAt = new Date().toISOString();
  return true;
}

export function demoActiveCredit(deviceToken: string): AiCredit | null {
  const profile = profiles.get(deviceToken);
  return profile?.credits.find((credit) => !credit.redeemed) ?? null;
}

export function demoAddCredit(deviceToken: string, credit: AiCredit): void {
  const profile = profiles.get(deviceToken);
  if (profile) profile.credits.push(credit);
}

export function demoHasBirthdayMessage(deviceToken: string): boolean {
  const profile = profiles.get(deviceToken);
  return Boolean(profile?.messages.some((message) => message.kind === "birthday"));
}

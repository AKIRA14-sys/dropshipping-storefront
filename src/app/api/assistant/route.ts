import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import {
  DEVICE_TOKEN_PATTERN,
  deleteProfile,
  ensureBirthdayCredit,
  ensureBirthdayMessage,
  findOrCreateProfile,
  getAiSettingsRaw,
  isAssistantModelConfigured,
  listMessages,
  loadActiveCredit,
  loadRecentTurns,
  markMessageRead,
  saveTurn,
  touchProfile,
  updateProfile,
} from "@/lib/ai-profile-server";
import { sanitizeProfilePatch, settingsFromStore } from "@/lib/ai-profile";
import { birthdayGreeting, answerAsNezuko } from "@/lib/ai-respond";
import { isValidBirthday, isValidBirthYear, normalizeNigerianStateText } from "@/lib/ai-assistant-server";
import {
  getActiveShippingZones,
  getSupabaseAdminClient,
  verifyAuthenticatedUser,
} from "@/lib/supabase/server";
import {
  demoActiveCredit,
  demoAddCredit,
  demoAddMessage,
  demoDelete,
  demoFindOrCreate,
  demoHasBirthdayMessage,
  demoMarkRead,
  demoMessages,
  demoRecentTurns,
  demoSaveTurn,
  demoUpdate,
} from "@/lib/ai-demo-store";
import { birthdayCreditWindow } from "@/lib/ai-assistant";
import { getCatalog } from "@/lib/products";
import { getStoreSettings } from "@/lib/store-settings-server";
import type { AiChatTurn } from "@/types/ai-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 12_000;
const MAX_MESSAGE_CHARS = 600;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 12;

// Per-instance sliding window. Serverless instances are short-lived, so this is
// a cheap abuse brake rather than a hard quota.
const rateBuckets = new Map<string, number[]>();

function rateLimited(key: string): boolean {
  const now = Date.now();
  const bucket = (rateBuckets.get(key) ?? []).filter((stamp) => now - stamp < RATE_LIMIT_WINDOW_MS);
  if (bucket.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(key, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(key, bucket);
  if (rateBuckets.size > 5000) {
    for (const [entry, stamps] of rateBuckets) {
      if (!stamps.length || now - stamps[stamps.length - 1] > RATE_LIMIT_WINDOW_MS) rateBuckets.delete(entry);
    }
  }
  return false;
}

function noStore(json: unknown, status = 200) {
  return NextResponse.json(json, { status, headers: { "Cache-Control": "private, no-store" } });
}

interface AssistantBody {
  action?: unknown;
  deviceToken?: unknown;
  message?: unknown;
  history?: unknown;
  page?: unknown;
  productSlug?: unknown;
  profile?: unknown;
  messageId?: unknown;
}

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) return noStore({ error: "Request is too large." }, 413);

  let body: AssistantBody;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES)
      return noStore({ error: "Request is too large." }, 413);
    body = JSON.parse(raw) as AssistantBody;
  } catch {
    return noStore({ error: "Could not read the request." }, 400);
  }

  const deviceToken = typeof body.deviceToken === "string" ? body.deviceToken.trim() : "";
  if (!DEVICE_TOKEN_PATTERN.test(deviceToken)) return noStore({ error: "Invalid session." }, 400);

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  if (rateLimited(`${ip}:${deviceToken}`)) {
    return noStore({ error: "Too many messages. Please wait a moment or chat on WhatsApp." }, 429);
  }

  const [rawSettings, storeSettings] = await Promise.all([getAiSettingsRaw(), getStoreSettings()]);
  const ai = settingsFromStore(storeSettings, rawSettings);

  const user = await verifyAuthenticatedUser(request);

  if (!ai.enabled) {
    return noStore({
      error: "The assistant is resting right now. Please chat with us on WhatsApp.",
      whatsappNumber: storeSettings.whatsappNumber,
    });
  }

  const action = typeof body.action === "string" ? body.action : "";
  const adminConfigured = Boolean(getSupabaseAdminClient());

  // Without a database (local preview, demo deploy) NEZUKO still answers from
  // real store settings and the catalogue, holding the profile in memory only.
  if (!adminConfigured) {
    return demoHandler(body, action, deviceToken, ai, storeSettings, user?.id ?? null);
  }

  const profile = await findOrCreateProfile({ deviceToken, userId: user?.id ?? null });
  if (!profile) return noStore({ error: "The assistant is unavailable right now." }, 503);

  if (action === "bootstrap") {
    const { credit } = await ensureBirthdayCredit(profile, ai);
    await ensureBirthdayMessage(profile, ai, birthdayGreeting(storeSettings, profile));
    return noStore({
      profile: { ...profile, onboarded: profile.onboarded },
      messages: await listMessages(profile.id, 10),
      credit,
      settings: ai,
      modelReady: isAssistantModelConfigured(),
    });
  }

  if (action === "save-profile") {
    const patch = sanitizeProfilePatch(body.profile);
    // Birthday sanity: a valid day/month pair or nothing at all.
    if (patch.birth_day !== undefined || patch.birth_month !== undefined) {
      const day = (patch.birth_day ?? profile.birthDay) as number | null;
      const month = (patch.birth_month ?? profile.birthMonth) as number | null;
      if (!isValidBirthday(day, month)) return noStore({ error: "Please check your birthday date." }, 400);
    }
    if (patch.birth_year !== undefined) {
      const year = patch.birth_year as number | null;
      if (!isValidBirthYear(year)) return noStore({ error: "Please check your birth year." }, 400);
    }
    if (ai.birthYearRequired && !patch.birth_year && !profile.birthYear) {
      return noStore({ error: "Please add your birth year." }, 400);
    }
    if (patch.state_region) {
      patch.state_region = normalizeNigerianStateText(String(patch.state_region));
    }
    const saved = await updateProfile(profile.id, patch);
    if (!saved) return noStore({ error: "Could not save your details." }, 500);
    const updated = await findOrCreateProfile({ deviceToken, userId: user?.id ?? null });
    const { credit } = updated ? await ensureBirthdayCredit(updated, ai) : { credit: null };
    return noStore({ profile: updated, credit });
  }

  if (action === "messages") {
    return noStore({
      messages: await listMessages(profile.id, 20),
      credit: await loadActiveCredit(profile.id),
    });
  }

  if (action === "read-message") {
    const messageId = typeof body.messageId === "string" ? body.messageId : "";
    if (!messageId) return noStore({ error: "Missing message id." }, 400);
    return noStore({ ok: await markMessageRead(profile.id, messageId) });
  }

  if (action === "forget-me") {
    const removed = await deleteProfile(profile.id, deviceToken);
    return noStore({ ok: removed });
  }

  if (action !== "chat") return noStore({ error: "Unknown action." }, 400);

  const message = typeof body.message === "string" ? body.message.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  if (!message) return noStore({ error: "Please type a question." }, 400);

  const history: AiChatTurn[] = Array.isArray(body.history)
    ? body.history
        .filter(
          (turn): turn is AiChatTurn =>
            Boolean(turn) &&
            typeof turn === "object" &&
            ((turn as AiChatTurn).role === "user" || (turn as AiChatTurn).role === "assistant") &&
            typeof (turn as AiChatTurn).content === "string",
        )
        .slice(-8)
        .map((turn) => ({ role: turn.role, content: turn.content.slice(0, MAX_MESSAGE_CHARS) }))
    : await loadRecentTurns(profile.id, 8);

  const [catalog, zones] = await Promise.all([getCatalog(), getActiveShippingZones()]);
  const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];

  const answer = await answerAsNezuko(
    {
      settings: storeSettings,
      ai,
      profile,
      zones,
      products,
      page: {
        path: typeof body.page === "string" ? body.page.slice(0, 200) : "/",
        productSlug: typeof body.productSlug === "string" ? body.productSlug.slice(0, 120) : undefined,
      },
    },
    message,
    history,
    { requestId: crypto.randomUUID() },
  );

  await Promise.all([saveTurn(profile.id, "user", message), saveTurn(profile.id, "assistant", answer.reply)]);
  await touchProfile(profile.id);

  const [creditResult, credit] = await Promise.all([
    ensureBirthdayCredit(profile, ai),
    loadActiveCredit(profile.id),
  ]);

  return noStore({
    reply: answer.reply,
    products: answer.products,
    handoff: answer.handoff,
    source: answer.source,
    credit: credit ?? creditResult.credit,
    whatsappNumber: storeSettings.whatsappNumber,
  });
}

async function demoHandler(
  body: {
    message?: unknown;
    history?: unknown;
    page?: unknown;
    productSlug?: unknown;
    profile?: unknown;
    messageId?: unknown;
  },
  action: string,
  deviceToken: string,
  ai: ReturnType<typeof settingsFromStore>,
  storeSettings: Awaited<ReturnType<typeof getStoreSettings>>,
  userId: string | null,
) {
  let profile = demoFindOrCreate(deviceToken, userId);

  if (action === "bootstrap" || action === "save-profile") {
    if (action === "save-profile") {
      const saved = demoUpdate(deviceToken, sanitizeProfilePatch(body.profile));
      if (!saved) return noStore({ error: "Could not save your details." }, 400);
      profile = saved;
    }

    let credit = demoActiveCredit(deviceToken) ?? null;
    if (ai.birthdayEnabled && profile.birthDay && profile.birthMonth) {
      const { isBirthdayWindow } = await import("@/lib/ai-assistant");
      if (isBirthdayWindow(profile.birthMonth, profile.birthDay, ai.birthdayWindowDays)) {
        if (!credit) {
          const window = birthdayCreditWindow(profile.birthMonth, profile.birthDay);
          credit = {
            id: `demo-credit-${deviceToken.slice(0, 8)}`,
            kind: "birthday",
            amountNgn: ai.birthdayDiscountNgn,
            minOrderNgn: ai.birthdayMinOrderNgn,
            validFrom: window.validFrom,
            validUntil: window.validUntil,
            redeemed: false,
          };
          demoAddCredit(deviceToken, credit);
        }
        if (ai.messagesEnabled && !demoHasBirthdayMessage(deviceToken)) {
          demoAddMessage(deviceToken, {
            id: `demo-msg-${Date.now()}`,
            kind: "birthday",
            title: "Happy birthday from NEXTVO 🎂",
            body: birthdayGreeting(storeSettings, profile),
            productSlugs: [],
            ctaHref: "/",
            readAt: null,
            createdAt: new Date().toISOString(),
          });
        }
      }
    }

    return noStore({
      profile,
      messages: demoMessages(deviceToken),
      credit,
      settings: ai,
      modelReady: isAssistantModelConfigured(),
    });
  }

  if (action === "messages") {
    return noStore({ messages: demoMessages(deviceToken), credit: demoActiveCredit(deviceToken) });
  }

  if (action === "read-message") {
    const messageId = typeof body.messageId === "string" ? body.messageId : "";
    return noStore({ ok: messageId ? demoMarkRead(deviceToken, messageId) : false });
  }

  if (action === "forget-me") {
    return noStore({ ok: demoDelete(deviceToken) });
  }

  if (action !== "chat") return noStore({ error: "Unknown action." }, 400);

  const message = typeof body.message === "string" ? body.message.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  if (!message) return noStore({ error: "Please type a question." }, 400);

  const history: AiChatTurn[] = Array.isArray(body.history)
    ? body.history.filter(
        (turn): turn is AiChatTurn =>
          Boolean(turn) &&
          typeof turn === "object" &&
          ((turn as AiChatTurn).role === "user" || (turn as AiChatTurn).role === "assistant") &&
          typeof (turn as AiChatTurn).content === "string",
      )
    : demoRecentTurns(deviceToken);

  const [catalog, zones] = await Promise.all([getCatalog(), getActiveShippingZones()]);
  const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];

  const answer = await answerAsNezuko(
    {
      settings: storeSettings,
      ai,
      profile,
      zones,
      products,
      page: {
        path: typeof body.page === "string" ? body.page.slice(0, 200) : "/",
        productSlug: typeof body.productSlug === "string" ? body.productSlug.slice(0, 120) : undefined,
      },
    },
    message,
    history.slice(-8),
    { requestId: crypto.randomUUID() },
  );

  demoSaveTurn(deviceToken, "user", message);
  demoSaveTurn(deviceToken, "assistant", answer.reply);

  return noStore({
    reply: answer.reply,
    products: answer.products,
    handoff: answer.handoff,
    source: answer.source,
    credit: demoActiveCredit(deviceToken),
    whatsappNumber: storeSettings.whatsappNumber,
  });
}

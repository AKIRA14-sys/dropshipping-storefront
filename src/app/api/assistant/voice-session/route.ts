import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { DEVICE_TOKEN_PATTERN } from "@/lib/ai-profile-server";
import { recordVoiceSessionEvent, type VoiceSessionEvent } from "@/lib/assistant-analytics";
import { verifyAuthenticatedUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/assistant/voice-session
 *
 * Records one NEZUKO voice-session lifecycle event (offered, declined, ignored,
 * answered, ended, failed) into `public.ai_voice_sessions` via the server-side
 * admin client. The table is service-role only (migration 013), so storefront
 * visitors can write events through this route but can never read analytics.
 *
 * Idempotent by design: React StrictMode double-effects and repeated requests
 * cannot create duplicate session rows. The response always tells the truth —
 * `recorded: false` means the row was NOT saved (for example because migration
 * 013 has not been applied), and a server-side diagnostic explains why.
 */

const MAX_BODY_BYTES = 4_000;
const EVENTS: VoiceSessionEvent[] = ["offered", "declined", "ignored", "answered", "ended", "failed"];

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;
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

interface VoiceSessionBody {
  deviceToken?: unknown;
  sessionId?: unknown;
  event?: unknown;
  agent?: unknown;
  failureReason?: unknown;
  speechToTextProvider?: unknown;
  ttsProvider?: unknown;
  ttsModel?: unknown;
}

export async function POST(request: NextRequest) {
  let body: VoiceSessionBody;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES)
      return noStore({ error: "Request is too large." }, 413);
    body = JSON.parse(raw) as VoiceSessionBody;
  } catch {
    return noStore({ error: "Could not read the request." }, 400);
  }

  const deviceToken = typeof body.deviceToken === "string" ? body.deviceToken.trim() : "";
  if (!DEVICE_TOKEN_PATTERN.test(deviceToken)) return noStore({ error: "Invalid session." }, 400);

  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const event = typeof body.event === "string" ? body.event.trim() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    return noStore({ error: "Invalid session id." }, 400);
  }
  if (!EVENTS.includes(event as VoiceSessionEvent)) return noStore({ error: "Unknown event." }, 400);

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  if (rateLimited(`${ip}:${deviceToken}`)) {
    return noStore({ error: "Too many events." }, 429);
  }

  const user = await verifyAuthenticatedUser(request);

  const status = await recordVoiceSessionEvent({
    sessionId,
    event: event as VoiceSessionEvent,
    deviceToken,
    userId: user?.id ?? null,
    agent: body.agent === "zenitsu" ? "zenitsu" : "nezuko",
    failureReason: typeof body.failureReason === "string" ? body.failureReason : "",
    speechToTextProvider:
      typeof body.speechToTextProvider === "string" ? body.speechToTextProvider : "browser",
    ttsProvider: typeof body.ttsProvider === "string" ? body.ttsProvider : "fish-audio",
    ttsModel: typeof body.ttsModel === "string" ? body.ttsModel : "",
  });

  // Never pretend: "dropped" means the analytics row was not saved (e.g. the
  // migration 013 tables are absent). The client keeps working regardless.
  return noStore({
    ok: status !== "dropped",
    recorded: status === "recorded",
    ...(status === "dropped" ? { reason: "analytics-unavailable" } : {}),
  });
}

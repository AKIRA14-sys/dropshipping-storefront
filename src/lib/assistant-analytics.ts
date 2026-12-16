import "server-only";
import { createHash } from "node:crypto";
import { getSupabaseAdminClient } from "@/lib/supabase/server";

/**
 * NEZUKO voice-session and AI-usage persistence (migration 013).
 *
 * Two tables, both service-role only and never readable by storefront visitors:
 *   - `ai_voice_sessions` — invitation/call lifecycle metadata. No audio, no
 *     transcripts, no raw device tokens (only a SHA-256 hash).
 *   - `ai_usage_events`   — one row per provider attempt. No prompts, no
 *     completions, no keys.
 *
 * Migration 013 is marked NOT APPLIED in the repository. Every write here is
 * therefore defensive: a missing table logs one clear server-side diagnostic
 * and the caller is told the row was dropped. Analytics must never break the
 * customer experience — nothing in this module throws.
 */

export type VoiceSessionEvent = "offered" | "declined" | "ignored" | "answered" | "ended" | "failed";

export type VoiceSessionState = "offered" | "declined" | "ignored" | "answered" | "ended" | "failed";

export type AnalyticsWriteStatus = "recorded" | "ignored" | "dropped";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One diagnostic per missing table per process — the log stays readable. */
const missingTableNotices = new Set<string>();

export function resetAnalyticsDiagnosticsForTests(): void {
  missingTableNotices.clear();
}

/** SHA-256 hex. The raw device token is never stored in analytics. */
export function hashDeviceToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

interface SupabaseErrorLike {
  code?: string;
  message?: string;
}

function isMissingRelationError(error: SupabaseErrorLike | null): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /does not exist|schema cache|could not find the table/i.test(error.message ?? "");
}

function noteMissingTable(table: string): void {
  if (missingTableNotices.has(table)) return;
  missingTableNotices.add(table);
  console.error(
    `[analytics] ${table} is missing — migration 013 is NOT APPLIED and analytics rows are being dropped. ` +
      "Review supabase/migrations/013_nezuko_voice_and_usage.sql and apply it manually.",
  );
}

function noteWriteFailure(table: string, error: SupabaseErrorLike | null): void {
  if (isMissingRelationError(error)) {
    noteMissingTable(table);
    return;
  }
  console.error(`[analytics] ${table} insert failed`, error?.code || "unknown");
}

const WRITE_TIMEOUT_MS = 3_000;

function writeSignal(): AbortSignal {
  try {
    return AbortSignal.timeout(WRITE_TIMEOUT_MS);
  } catch {
    return new AbortController().signal;
  }
}

/* ------------------------------------------------------------------ usage */

export interface AiUsageEventInput {
  surface?: "storefront" | "admin" | "system";
  agent?: "nezuko" | "zenitsu" | "system";
  task: string;
  provider: string;
  model?: string;
  ok: boolean;
  statusCode?: number | null;
  reason?: string;
  latencyMs?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  requestId?: string | null;
  flaggedAbuse?: boolean;
}

function bounded(value: string, max: number): string {
  return value.trim().slice(0, max);
}

/**
 * Writes one provider-attempt row. Never throws: a failed write is logged and
 * reported to the caller, and that is all.
 */
export async function recordAiUsageEvent(input: AiUsageEventInput): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    console.error("[analytics] admin client unavailable — usage event dropped");
    return false;
  }
  const row = {
    surface: input.surface ?? "storefront",
    agent: input.agent ?? "nezuko",
    task: bounded(input.task, 40),
    provider: bounded(input.provider, 40),
    model: bounded(input.model ?? "", 120),
    ok: input.ok,
    status_code: input.statusCode ?? null,
    reason: bounded(input.reason ?? "", 200),
    latency_ms: input.latencyMs ?? null,
    prompt_tokens: input.promptTokens ?? null,
    completion_tokens: input.completionTokens ?? null,
    total_tokens: input.totalTokens ?? null,
    request_id: input.requestId && isUuid(input.requestId) ? input.requestId : null,
    flagged_abuse: input.flaggedAbuse === true,
  };
  try {
    const { error } = await admin.from("ai_usage_events").insert(row).abortSignal(writeSignal());
    if (error) {
      noteWriteFailure("public.ai_usage_events", error);
      return false;
    }
    return true;
  } catch {
    console.error("[analytics] ai_usage_events insert threw");
    return false;
  }
}

/* ------------------------------------------------------------ voice session */

export interface VoiceSessionEventInput {
  sessionId: string;
  event: VoiceSessionEvent;
  /** Raw token from the client; hashed here and never stored raw. */
  deviceToken: string;
  userId?: string | null;
  agent?: "nezuko" | "zenitsu";
  failureReason?: string;
  speechToTextProvider?: string;
  ttsProvider?: string;
  ttsModel?: string;
}

/**
 * Applies one lifecycle event to `ai_voice_sessions`.
 *
 * Safe transitions (each session moves forward only):
 *   offered                → insert (idempotent: repeats are no-ops)
 *   offered → declined     | ignored | answered
 *   answered → ended       | failed
 *   offered → failed       (a call that broke before it was answered)
 *
 * Duplicate events (React StrictMode, retries) and illegal regressions return
 * "ignored" without writing. A missing table or failed write returns "dropped" —
 * the caller must not pretend the row was saved.
 */
export async function recordVoiceSessionEvent(input: VoiceSessionEventInput): Promise<AnalyticsWriteStatus> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    console.error("[analytics] admin client unavailable — voice session event dropped");
    return "dropped";
  }
  if (!isUuid(input.sessionId)) {
    console.error("[analytics] voice session event rejected — session id is not a UUID");
    return "dropped";
  }

  const nowIso = new Date().toISOString();
  const failureReason = bounded(input.failureReason ?? "", 200);
  const agent = input.agent === "zenitsu" ? "zenitsu" : "nezuko";

  let read: { state: string; answered_at: string | null } | null;
  try {
    const { data, error } = await admin
      .from("ai_voice_sessions")
      .select("state, answered_at")
      .eq("id", input.sessionId)
      .abortSignal(writeSignal())
      .maybeSingle();
    if (error) {
      noteWriteFailure("public.ai_voice_sessions", error);
      return "dropped";
    }
    read = (data as { state: string; answered_at: string | null } | null) ?? null;
  } catch {
    console.error("[analytics] ai_voice_sessions lookup threw");
    return "dropped";
  }

  if (!read) {
    // First event for this session: create the row in the state it implies.
    const startsLive = input.event === "answered" || input.event === "ended" || input.event === "failed";
    const row = {
      id: input.sessionId,
      agent,
      state: input.event,
      device_token_hash: hashDeviceToken(input.deviceToken),
      user_id: input.userId ?? null,
      offered_at: nowIso,
      answered_at: startsLive ? nowIso : null,
      ended_at: input.event === "ended" || input.event === "failed" ? nowIso : null,
      duration_seconds: input.event === "ended" ? 0 : null,
      failure_reason: input.event === "failed" ? failureReason : "",
      speech_to_text_provider: bounded(input.speechToTextProvider ?? "browser", 40),
      tts_provider: bounded(input.ttsProvider ?? "fish-audio", 40),
      tts_model: bounded(input.ttsModel ?? "", 120),
      recording_consented: false,
    };
    try {
      const { error } = await admin.from("ai_voice_sessions").insert(row).abortSignal(writeSignal());
      if (error) {
        // A duplicate insert (parallel retry racing the lookup) is a benign no-op.
        if (error.code === "23505") return "ignored";
        noteWriteFailure("public.ai_voice_sessions", error);
        return "dropped";
      }
      return "recorded";
    } catch {
      console.error("[analytics] ai_voice_sessions insert threw");
      return "dropped";
    }
  }

  // Forward-only transitions against the state we just read.
  const from = read.state as VoiceSessionState;
  let patch: Record<string, unknown> | null = null;
  if (input.event === "answered" && from === "offered") {
    patch = { state: "answered", answered_at: read.answered_at ?? nowIso };
  } else if ((input.event === "declined" || input.event === "ignored") && from === "offered") {
    patch = { state: input.event };
  } else if (input.event === "ended" && from === "answered") {
    patch = {
      state: "ended",
      ended_at: nowIso,
      duration_seconds: durationBetween(read.answered_at, nowIso),
    };
  } else if (input.event === "failed" && (from === "answered" || from === "offered")) {
    patch = {
      state: "failed",
      failure_reason: failureReason,
      ended_at: nowIso,
      duration_seconds: from === "answered" ? durationBetween(read.answered_at, nowIso) : null,
    };
  }

  if (!patch) return "ignored";

  try {
    const { error } = await admin
      .from("ai_voice_sessions")
      .update(patch)
      .eq("id", input.sessionId)
      .eq("state", from)
      .abortSignal(writeSignal());
    if (error) {
      noteWriteFailure("public.ai_voice_sessions", error);
      return "dropped";
    }
    return "recorded";
  } catch {
    console.error("[analytics] ai_voice_sessions update threw");
    return "dropped";
  }
}

function durationBetween(answeredAt: string | null, endedAt: string): number | null {
  if (!answeredAt) return null;
  const started = Date.parse(answeredAt);
  const ended = Date.parse(endedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) return null;
  return Math.max(0, Math.round((ended - started) / 1000));
}

/**
 * Best-effort removal of a customer's voice-session rows. Used by Forget Me.
 * A missing analytics table must never block profile deletion, so every result
 * here is swallowed.
 */
export async function deleteVoiceSessionsFor(profileId: string, deviceToken?: string | null): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  try {
    await admin.from("ai_voice_sessions").delete().eq("profile_id", profileId).abortSignal(writeSignal());
    if (deviceToken) {
      await admin
        .from("ai_voice_sessions")
        .delete()
        .eq("device_token_hash", hashDeviceToken(deviceToken))
        .abortSignal(writeSignal());
    }
  } catch {
    // Analytics table missing (migration 013 not applied) or transient error.
  }
}

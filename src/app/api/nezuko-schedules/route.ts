/**
 * NEZUKO schedules API (Part 12). Real `nezuko_schedules` rows owned by the
 * customer's ai_customer_profiles record — list/create/update/pause/resume/
 * cancel/delete with server-side validation (src/lib/nezuko-schedules.ts).
 *
 * Outgoing-call schedules are stored and shown, never executed here: telephone
 * calls require a real telephony provider (docs/nezuko-telephony-requirements.md).
 * Server-side execution of reminders happens in ./run/route.ts (cron), which
 * is browser-independent.
 */
import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { DEVICE_TOKEN_PATTERN, findOrCreateProfile, getAiSettingsRaw } from "@/lib/ai-profile-server";
import { settingsFromStore } from "@/lib/ai-profile";
import { getSupabaseAdminClient, verifyAuthenticatedUser } from "@/lib/supabase/server";
import { getStoreSettings } from "@/lib/store-settings-server";
import {
  DEFAULT_TIMEZONE,
  shiftForQuietHours,
  transitionSchedule,
  validateSchedule,
  type ScheduleKind,
  type ScheduleRepeat,
  type ScheduleStatus,
} from "@/lib/nezuko-schedules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8_000;

function noStore(json: unknown, status = 200) {
  return NextResponse.json(json, { status, headers: { "Cache-Control": "private, no-store" } });
}

interface ScheduleBody {
  action?: unknown;
  deviceToken?: unknown;
  id?: unknown;
  kind?: unknown;
  title?: unknown;
  notes?: unknown;
  runsAt?: unknown;
  timezone?: unknown;
  repeat?: unknown;
  endAt?: unknown;
  consentVoice?: unknown;
  consentBrowserCall?: unknown;
  consentOutgoingCall?: unknown;
  quietHoursStart?: unknown;
  quietHoursEnd?: unknown;
  event?: unknown;
}

// --- Demo fallback (no database configured): in-memory per session ---------
const demoSchedules = new Map<string, Record<string, unknown>[]>();

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) return noStore({ error: "Request is too large." }, 413);

  let body: ScheduleBody;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf-8") > MAX_BODY_BYTES)
      return noStore({ error: "Request is too large." }, 413);
    body = JSON.parse(raw) as ScheduleBody;
  } catch {
    return noStore({ error: "Could not read the request." }, 400);
  }

  const deviceToken = typeof body.deviceToken === "string" ? body.deviceToken.trim() : "";
  if (!DEVICE_TOKEN_PATTERN.test(deviceToken)) return noStore({ error: "Invalid session." }, 400);

  const [rawSettings, storeSettings] = await Promise.all([getAiSettingsRaw(), getStoreSettings()]);
  const ai = settingsFromStore(storeSettings, rawSettings);
  if (!ai.enabled) return noStore({ error: "NEZUKO is resting right now." }, 503);

  const action = typeof body.action === "string" ? body.action : "";
  const admin = getSupabaseAdminClient();

  if (!admin) {
    // Demo mode: schedules live only for this session, clearly labelled.
    const rows = demoSchedules.get(deviceToken) ?? [];
    if (action === "list") return noStore({ schedules: rows, demo: true });
    if (action === "create") {
      const parsed = parseInput(body);
      if (!parsed.ok) return noStore({ errors: parsed.errors }, 400);
      const row = {
        id: `demo-${Date.now()}`,
        status: "scheduled",
        ...parsed.value,
        createdAt: new Date().toISOString(),
      };
      rows.push(row);
      demoSchedules.set(deviceToken, rows);
      return noStore({ schedule: row, demo: true });
    }
    return noStore({ error: "Demo mode supports listing and creating only." }, 400);
  }

  const user = await verifyAuthenticatedUser(request);
  const profile = await findOrCreateProfile({ deviceToken, userId: user?.id ?? null });
  if (!profile) return noStore({ error: "Unavailable right now." }, 503);

  if (action === "list") {
    const { data, error } = await admin
      .from("nezuko_schedules")
      .select("*")
      .eq("profile_id", profile.id)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return noStore({ schedules: [], schema_unavailable: true });
    return noStore({ schedules: (data ?? []).map(mapRow) });
  }

  if (action === "create") {
    const parsed = parseInput(body);
    if (!parsed.ok) return noStore({ errors: parsed.errors }, 400);
    const value = parsed.value;
    const runsAt = shiftForQuietHours(
      value.runsAt,
      value.timezone,
      value.quietHoursStart ?? "",
      value.quietHoursEnd ?? "",
    );
    const { data, error } = await admin
      .from("nezuko_schedules")
      .insert({
        profile_id: profile.id,
        kind: value.kind,
        title: value.title,
        notes: value.notes,
        runs_at: runsAt,
        timezone: value.timezone,
        repeat: value.repeat,
        end_at: value.endAt,
        consent_voice: value.consentVoice,
        consent_browser_call: value.consentBrowserCall,
        consent_outgoing_call: value.consentOutgoingCall,
        quiet_hours_start: value.quietHoursStart || null,
        quiet_hours_end: value.quietHoursEnd || null,
        status: "scheduled",
      })
      .select("*")
      .maybeSingle();
    if (error) return noStore({ errors: ["Could not save the schedule (is migration 015 applied?)"] }, 503);
    return noStore({ schedule: mapRow(data) });
  }

  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return noStore({ error: "Missing schedule id." }, 400);

  // Ownership check for every mutation below.
  const { data: existing, error: existingError } = await admin
    .from("nezuko_schedules")
    .select("*")
    .eq("id", id)
    .eq("profile_id", profile.id)
    .maybeSingle();
  if (existingError || !existing) return noStore({ error: "Schedule not found." }, 404);

  if (action === "delete") {
    await admin.from("nezuko_schedules").delete().eq("id", id).eq("profile_id", profile.id);
    return noStore({ ok: true });
  }

  if (action === "transition") {
    const event = typeof body.event === "string" ? body.event : "";
    const next = transitionSchedule(existing.status as ScheduleStatus, event as never);
    if (!next) return noStore({ error: "That change is not allowed." }, 409);
    const { data } = await admin
      .from("nezuko_schedules")
      .update({ status: next, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("profile_id", profile.id)
      .select("*")
      .maybeSingle();
    return noStore({ schedule: mapRow(data ?? existing) });
  }

  return noStore({ error: "Unknown action." }, 400);
}

function parseInput(body: ScheduleBody) {
  return validateSchedule({
    kind: (typeof body.kind === "string" ? body.kind : "") as ScheduleKind,
    title: typeof body.title === "string" ? body.title : "",
    notes: typeof body.notes === "string" ? body.notes : "",
    runsAt: typeof body.runsAt === "string" ? body.runsAt : "",
    timezone: typeof body.timezone === "string" ? body.timezone : DEFAULT_TIMEZONE,
    repeat: (typeof body.repeat === "string" ? body.repeat : "none") as ScheduleRepeat,
    endAt: typeof body.endAt === "string" ? body.endAt : null,
    consentVoice: body.consentVoice === true,
    consentBrowserCall: body.consentBrowserCall === true,
    consentOutgoingCall: body.consentOutgoingCall === true,
    quietHoursStart: typeof body.quietHoursStart === "string" ? body.quietHoursStart : undefined,
    quietHoursEnd: typeof body.quietHoursEnd === "string" ? body.quietHoursEnd : undefined,
  });
}

function mapRow(row: Record<string, unknown> | null) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    notes: row.notes,
    runsAt: row.runs_at,
    timezone: row.timezone,
    repeat: row.repeat,
    endAt: row.end_at,
    consentVoice: row.consent_voice,
    consentBrowserCall: row.consent_browser_call,
    consentOutgoingCall: row.consent_outgoing_call,
    quietHoursStart: row.quiet_hours_start,
    quietHoursEnd: row.quiet_hours_end,
    status: row.status,
    attempts: row.attempts,
    lastRunAt: row.last_run_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

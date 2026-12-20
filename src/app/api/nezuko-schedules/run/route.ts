/**
 * Server-side schedule execution (Part 12) — called by Vercel Cron, never by
 * the browser. Claims due `nezuko_schedules` rows atomically (single-claim
 * update), writes the real reminder into the customer's in-app inbox
 * (`ai_customer_messages`), and advances or completes the schedule.
 *
 * Outgoing telephone calls (kind 'outgoing_call') are NEVER executed or
 * simulated here: they require a real telephony provider
 * (docs/nezuko-telephony-requirements.md). They are reported as skipped.
 */
import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import {
  DEFAULT_TIMEZONE,
  nextRunAfter,
  shiftForQuietHours,
  type ScheduleKind,
  type ScheduleRepeat,
} from "@/lib/nezuko-schedules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BATCH_SIZE = 10;

function nowIso() {
  return new Date().toISOString();
}

function reminderMessage(kind: ScheduleKind, title: string, notes: string) {
  const prefix =
    kind === "shopping_reminder"
      ? "Shopping reminder"
      : kind === "product_follow_up"
        ? "Product follow-up"
        : "Scheduled chat";
  return {
    kind: kind === "call_invitation" ? "scheduled_conversation" : kind,
    title: title.slice(0, 110),
    body: `${prefix}: ${title}${notes ? ` — ${notes}` : ""}`.slice(0, 590),
  };
}

export async function GET(request: NextRequest) {
  const secret = process.env.NEZUKO_CRON_SECRET ?? "";
  if (!secret) {
    return NextResponse.json(
      { error: "Schedule execution is not configured. Set NEZUKO_CRON_SECRET." },
      { status: 503 },
    );
  }
  const provided =
    request.headers.get("x-cron-secret") ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    "";
  if (provided !== secret) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "No database configured." }, { status: 503 });

  const { data: due, error: dueError } = await admin
    .from("nezuko_schedules")
    .select("*")
    .in("status", ["scheduled", "upcoming"])
    .lte("runs_at", nowIso())
    .order("runs_at", { ascending: true })
    .limit(BATCH_SIZE);
  if (dueError) {
    return NextResponse.json(
      { error: "nezuko_schedules unavailable (migration 015 not applied?)." },
      { status: 503 },
    );
  }

  const completed: string[] = [];
  const skippedOutgoingCalls: string[] = [];
  const failed: { id: string; error: string }[] = [];
  const rescheduled: string[] = [];

  for (const row of due ?? []) {
    // Outgoing telephone calls are never executed without a real provider.
    if (row.kind === "outgoing_call") {
      skippedOutgoingCalls.push(row.id);
      continue;
    }

    // Atomic single-claim: only one worker may process this row.
    const { data: claimed } = await admin
      .from("nezuko_schedules")
      .update({ status: "processing", attempts: (row.attempts ?? 0) + 1, updated_at: nowIso() })
      .eq("id", row.id)
      .in("status", ["scheduled", "upcoming"])
      .select("id")
      .maybeSingle();
    if (!claimed) continue; // someone else claimed it

    const message = reminderMessage(row.kind as ScheduleKind, row.title ?? "Reminder", row.notes ?? "");
    const { error: messageError } = await admin.from("ai_customer_messages").insert({
      profile_id: row.profile_id,
      kind: message.kind,
      title: message.title,
      body: message.body,
    });

    if (messageError) {
      await admin
        .from("nezuko_schedules")
        .update({
          status: "failed",
          last_error: String(messageError.message ?? messageError).slice(0, 500),
          updated_at: nowIso(),
        })
        .eq("id", row.id);
      failed.push({ id: row.id, error: "Could not deliver the reminder." });
      continue;
    }

    const next = nextRunAfter(
      {
        kind: row.kind,
        title: row.title,
        runsAt: row.runs_at,
        timezone: row.timezone || DEFAULT_TIMEZONE,
        repeat: (row.repeat ?? "none") as ScheduleRepeat,
        endAt: row.end_at ?? null,
        consentVoice: false,
        consentBrowserCall: false,
        consentOutgoingCall: false,
      },
      row.runs_at,
    );

    if (next) {
      const shifted = shiftForQuietHours(
        next,
        row.timezone || DEFAULT_TIMEZONE,
        row.quiet_hours_start ?? "",
        row.quiet_hours_end ?? "",
      );
      await admin
        .from("nezuko_schedules")
        .update({ status: "scheduled", runs_at: shifted, last_run_at: nowIso(), updated_at: nowIso() })
        .eq("id", row.id);
      rescheduled.push(row.id);
    } else {
      await admin
        .from("nezuko_schedules")
        .update({ status: "completed", last_run_at: nowIso(), updated_at: nowIso() })
        .eq("id", row.id);
      completed.push(row.id);
    }
  }

  return NextResponse.json(
    {
      claimed: (due ?? []).length,
      completed,
      rescheduled,
      failed,
      skipped_outgoing_calls: skippedOutgoingCalls,
      note: skippedOutgoingCalls.length
        ? "Outgoing telephone calls were not executed: no telephony provider is configured (never simulated)."
        : undefined,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

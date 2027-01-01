/**
 * NEZUKO scheduling domain (Part 12) and the verified-gate vocabulary for
 * outgoing telephone calls (Part 13). Pure logic: validation, quiet hours,
 * recurrence, and single-claim status transitions. The API layer persists
 * these as real `nezuko_schedules` rows and executes them server-side.
 *
 * Outgoing telephone calls are NEVER simulated: a schedule of kind
 * "outgoing_call" is only ever created (with the customer's explicit consent)
 * and shown with statuses from this module's vocabulary once a real telephony
 * provider is configured — see docs/nezuko-telephony-requirements.md.
 */
export const DEFAULT_TIMEZONE = "Africa/Lagos";

export type ScheduleKind =
  "shopping_reminder" | "product_follow_up" | "scheduled_conversation" | "call_invitation" | "outgoing_call";

export type ScheduleStatus = "scheduled" | "upcoming" | "processing" | "completed" | "failed" | "cancelled";

export type ScheduleRepeat = "none" | "daily" | "weekly" | "monthly";

export interface NezukoScheduleInput {
  kind: ScheduleKind;
  title: string;
  notes?: string;
  /** ISO-8601 instant, ideally with the schedule's UTC offset. */
  runsAt: string;
  timezone: string;
  repeat: ScheduleRepeat;
  endAt?: string | null;
  consentVoice: boolean;
  consentBrowserCall: boolean;
  consentOutgoingCall: boolean;
  /** "HH:mm" local time in `timezone`. */
  quietHoursStart?: string;
  quietHoursEnd?: string;
}

export interface NezukoScheduleRecord extends NezukoScheduleInput {
  id: string;
  status: ScheduleStatus;
  timezone: string;
}

export type ScheduleTransitionEvent = "claim" | "complete" | "fail" | "cancel" | "pause" | "resume";

const REPEATS: ScheduleRepeat[] = ["none", "daily", "weekly", "monthly"];
const KINDS: ScheduleKind[] = [
  "shopping_reminder",
  "product_follow_up",
  "scheduled_conversation",
  "call_invitation",
  "outgoing_call",
];
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function validateSchedule(
  input: NezukoScheduleInput,
  now: number = Date.now(),
): { ok: true; value: NezukoScheduleInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const title = (input.title ?? "").trim();
  if (!title || title.length > 120) errors.push("A short title is required (up to 120 characters).");
  if (!KINDS.includes(input.kind)) errors.push("Unknown schedule type.");

  const timezone = (input.timezone ?? "").trim() || DEFAULT_TIMEZONE;
  if (!isValidTimezone(timezone)) errors.push("Unknown timezone.");

  const runsAt = Date.parse(input.runsAt ?? "");
  if (!Number.isFinite(runsAt)) errors.push("A valid date and time is required.");
  else if (runsAt < now - 60_000) errors.push("The date and time must be in the future.");

  if (input.endAt) {
    const end = Date.parse(input.endAt);
    if (!Number.isFinite(end)) errors.push("A valid end date is required.");
    else if (Number.isFinite(runsAt) && end <= runsAt)
      errors.push("The end date must be after the run time.");
  }
  if (!REPEATS.includes(input.repeat)) errors.push("Unknown repeat setting.");
  if (input.repeat !== "none" && !input.endAt) {
    // Repeating schedules must have a boundary: no surprise recurrences.
    errors.push("A repeating schedule needs an end date.");
  }

  for (const value of [input.quietHoursStart, input.quietHoursEnd]) {
    if (value && !TIME_PATTERN.test(value)) errors.push("Quiet hours must look like 22:00.");
  }

  if (input.kind === "call_invitation" && !input.consentBrowserCall && !input.consentVoice) {
    errors.push("Voice-call invitations need your consent first.");
  }
  if (input.kind === "scheduled_conversation" && !input.consentBrowserCall && !input.consentVoice) {
    errors.push("Scheduled conversations need your consent first.");
  }
  if (input.kind === "outgoing_call" && !input.consentOutgoingCall) {
    errors.push("Outgoing telephone calls need your explicit consent first.");
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      ...input,
      title,
      timezone,
      notes: (input.notes ?? "").slice(0, 2000),
      endAt: input.endAt ?? null,
    },
  };
}

/** Local wall-clock parts of an instant in a timezone. */
function localParts(iso: string, timezone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(new Date(iso));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
  };
}

/** Converts a local wall-clock time in a timezone to an ISO instant (2-pass). */
function zonedToIso(
  wall: { year: number; month: number; day: number; hour: number; minute: number },
  timezone: string,
): string {
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  const asLocal = localParts(new Date(guess).toISOString(), timezone);
  const desired = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  const got = Date.UTC(asLocal.year, asLocal.month - 1, asLocal.day, asLocal.hour, asLocal.minute, 0);
  return new Date(guess - (got - desired)).toISOString();
}

function parseClock(value: string): { hour: number; minute: number } {
  const [hour, minute] = value.split(":").map(Number);
  return { hour: hour ?? 0, minute: minute ?? 0 };
}

/**
 * Renders an instant as "YYYY-MM-DDTHH:mm:ss±HH:MM" in the given timezone's
 * wall clock (with the true offset), so scheduled times stay human-readable.
 */
function formatWithOffset(instantIso: string, timezone: string): string {
  const date = new Date(instantIso);
  const wall = localParts(instantIso, timezone);
  const pad = (value: number) => String(value).padStart(2, "0");
  const asUtcWall = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  const offsetMinutes = Math.round((asUtcWall - date.getTime()) / 60000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return (
    `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hour)}:${pad(wall.minute)}:00` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * If the instant falls inside quiet hours, move it to the end of the quiet
 * window (the next local wall-clock occurrence of `end`). Never silently
 * skipped: the run still happens, just later.
 */
export function shiftForQuietHours(iso: string, timezone: string, start: string, end: string): string {
  if (!start || !end || !TIME_PATTERN.test(start) || !TIME_PATTERN.test(end)) return iso;
  const parts = localParts(iso, timezone);
  const now = parts.hour * 60 + parts.minute;
  const startMin = parseClock(start).hour * 60 + parseClock(start).minute;
  const endMin = parseClock(end).hour * 60 + parseClock(end).minute;
  const crossesMidnight = startMin > endMin;
  const inside = crossesMidnight ? now >= startMin || now < endMin : now >= startMin && now < endMin;
  if (!inside) return iso;

  const endTime = parseClock(end);
  const target =
    crossesMidnight && now >= startMin
      ? addMonths({ ...parts, hour: endTime.hour, minute: endTime.minute }, 0) // same shape
      : { ...parts, hour: endTime.hour, minute: endTime.minute };
  // Crossing midnight: the end of the window is on the next calendar day.
  const wallNext = crossesMidnight && now >= startMin ? nextCalendarDay({ ...target }) : target;
  const candidate = zonedToIso(wallNext, timezone);
  if (Number.isNaN(new Date(candidate).getTime())) return iso;
  return formatWithOffset(candidate, timezone);
}

function nextCalendarDay(wall: { year: number; month: number; day: number; hour: number; minute: number }) {
  const day = new Date(Date.UTC(wall.year, wall.month - 1, wall.day));
  day.setUTCDate(day.getUTCDate() + 1);
  return {
    year: day.getUTCFullYear(),
    month: day.getUTCMonth() + 1,
    day: day.getUTCDate(),
    hour: wall.hour,
    minute: wall.minute,
  };
}

function addMonths(
  parts: { year: number; month: number; day: number; hour: number; minute: number },
  months: number,
) {
  const target = new Date(Date.UTC(parts.year, parts.month - 1 + months, 1));
  const year = target.getUTCFullYear();
  const month = target.getUTCMonth() + 1;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, day: Math.min(parts.day, daysInMonth), hour: parts.hour, minute: parts.minute };
}

/** Next occurrence after a completed run, or null when the schedule is done. */
export function nextRunAfter(schedule: NezukoScheduleInput, completedRunIso: string): string | null {
  if (schedule.repeat === "none") return null;
  const base = Date.parse(completedRunIso);
  if (!Number.isFinite(base)) return null;

  let nextIso: string;
  if (schedule.repeat === "daily") {
    nextIso = new Date(base + 24 * 3600 * 1000).toISOString();
  } else if (schedule.repeat === "weekly") {
    nextIso = new Date(base + 7 * 24 * 3600 * 1000).toISOString();
  } else {
    const parts = localParts(completedRunIso, schedule.timezone || DEFAULT_TIMEZONE);
    nextIso = zonedToIso(addMonths(parts, 1), schedule.timezone || DEFAULT_TIMEZONE);
  }

  if (schedule.endAt) {
    const end = Date.parse(schedule.endAt);
    if (Number.isFinite(end) && Date.parse(nextIso) > end) return null;
  }
  return nextIso;
}

export function isDue(schedule: { status: ScheduleStatus; runsAt: string }, nowIso: string): boolean {
  if (schedule.status !== "scheduled" && schedule.status !== "upcoming") return false;
  const run = Date.parse(schedule.runsAt);
  const now = Date.parse(nowIso);
  return Number.isFinite(run) && Number.isFinite(now) && run <= now;
}

/**
 * Single-claim status machine. The persistence layer must apply "claim" as an
 * atomic conditional update (…WHERE status IN ('scheduled','upcoming')) so two
 * workers can never execute the same schedule twice.
 */
export function transitionSchedule(
  current: ScheduleStatus,
  event: ScheduleTransitionEvent,
): ScheduleStatus | null {
  switch (event) {
    case "claim":
      return current === "scheduled" || current === "upcoming" ? "processing" : null;
    case "complete":
      return current === "processing" ? "completed" : null;
    case "fail":
      return current === "processing" || current === "scheduled" || current === "upcoming" ? "failed" : null;
    case "cancel":
      return current === "completed" || current === "cancelled" ? null : "cancelled";
    case "pause":
      return current === "scheduled" ? "upcoming" : null;
    case "resume":
      return current === "upcoming" ? "scheduled" : null;
    default:
      return null;
  }
}

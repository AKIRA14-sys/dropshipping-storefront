import { describe, expect, it } from "vitest";
import {
  validateSchedule,
  shiftForQuietHours,
  nextRunAfter,
  isDue,
  transitionSchedule,
  DEFAULT_TIMEZONE,
  type NezukoScheduleInput,
} from "@/lib/nezuko-schedules";

// Fixed reference clock: the fixtures are dated 2026-12-25 and must not depend on today's date.
const NOW = Date.parse("2026-12-01T00:00:00+01:00");
const validateAt = (input: NezukoScheduleInput) => validateSchedule(input, NOW);

const base: NezukoScheduleInput = {
  kind: "shopping_reminder",
  title: "Black Friday shopping",
  runsAt: "2026-12-25T09:00:00+01:00",
  timezone: "Africa/Lagos",
  repeat: "none",
  endAt: null,
  consentVoice: false,
  consentBrowserCall: false,
  consentOutgoingCall: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "07:00",
};

describe("NEZUKO schedule validation (Part 12)", () => {
  it("defaults the timezone to Africa/Lagos and accepts a valid schedule", () => {
    expect(DEFAULT_TIMEZONE).toBe("Africa/Lagos");
    const result = validateAt({ ...base, timezone: "" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.timezone).toBe("Africa/Lagos");
  });

  it("rejects bad inputs with clear errors", () => {
    expect(validateAt({ ...base, title: "" }).ok).toBe(false);
    expect(validateAt({ ...base, timezone: "Mars/Olympus" }).ok).toBe(false);
    expect(validateAt({ ...base, runsAt: "not-a-date" }).ok).toBe(false);
    expect(validateAt({ ...base, endAt: "2026-12-20T09:00:00+01:00" }).ok).toBe(false);
    expect(validateAt({ ...base, quietHoursStart: "25:99" }).ok).toBe(false);
  });

  it("requires consent flags for call kinds", () => {
    const invitation = validateAt({ ...base, kind: "call_invitation" });
    expect(invitation.ok).toBe(false);
    const consented = validateAt({ ...base, kind: "call_invitation", consentBrowserCall: true });
    expect(consented.ok).toBe(true);
    const outgoing = validateAt({ ...base, kind: "outgoing_call", consentOutgoingCall: true });
    expect(outgoing.ok).toBe(true);
    const noOutgoing = validateAt({ ...base, kind: "outgoing_call" });
    expect(noOutgoing.ok).toBe(false);
  });
});

describe("quiet hours and recurrence (Part 12)", () => {
  it("moves runs inside quiet hours to the end of quiet hours, never silently skipping", () => {
    // 23:30 Lagos is inside 22:00–07:00 → shifts to 07:00 the next local morning
    const shifted = shiftForQuietHours("2026-12-25T23:30:00+01:00", "Africa/Lagos", "22:00", "07:00");
    expect(shifted).toContain("07:00");
    expect(new Date(shifted).getTime()).toBeGreaterThan(new Date("2026-12-25T23:30:00+01:00").getTime());
    // 12:00 is outside quiet hours → unchanged
    expect(shiftForQuietHours("2026-12-25T12:00:00+01:00", "Africa/Lagos", "22:00", "07:00")).toBe(
      "2026-12-25T12:00:00+01:00",
    );
  });

  it("computes the next occurrence for repeats and stops at endAt", () => {
    const weekly = nextRunAfter({ ...base, repeat: "weekly" }, "2026-12-25T09:00:00+01:00");
    expect(new Date(weekly!).getTime()).toBe(
      new Date("2026-12-25T09:00:00+01:00").getTime() + 7 * 24 * 3600 * 1000,
    );
    const bounded = nextRunAfter(
      { ...base, repeat: "daily", endAt: "2026-12-26T23:59:00+01:00" },
      "2026-12-26T09:00:00+01:00",
    );
    expect(bounded).toBeNull();
  });

  it("knows what is due and enforces single-claim transitions", () => {
    expect(isDue({ ...base, status: "scheduled" } as never, "2026-12-25T09:01:00+01:00")).toBe(true);
    expect(isDue({ ...base, status: "scheduled" } as never, "2026-12-25T08:59:00+01:00")).toBe(false);
    expect(isDue({ ...base, status: "cancelled" } as never, "2026-12-26T09:01:00+01:00")).toBe(false);

    expect(transitionSchedule("scheduled", "claim")).toBe("processing");
    expect(transitionSchedule("upcoming", "claim")).toBe("processing");
    // Double-claim must fail atomically: processing cannot be claimed again.
    expect(transitionSchedule("processing", "claim")).toBeNull();
    expect(transitionSchedule("processing", "complete")).toBe("completed");
    expect(transitionSchedule("processing", "fail")).toBe("failed");
    expect(transitionSchedule("scheduled", "cancel")).toBe("cancelled");
    expect(transitionSchedule("completed", "cancel")).toBeNull();
    expect(transitionSchedule("scheduled", "resume")).toBeNull();
    expect(transitionSchedule("scheduled", "pause")).toBe("upcoming");
  });
});

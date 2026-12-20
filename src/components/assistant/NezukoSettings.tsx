"use client";

/**
 * NEZUKO settings area (Part 12) — a real settings surface, not a chat
 * message: schedule create/list/pause/resume/cancel/delete with date, time,
 * timezone (Africa/Lagos default), repeat and end date, quiet hours, consent
 * controls and disable switches. Outgoing telephone calls (Part 13) can be
 * scheduled here with explicit consent; they are never placed by the site —
 * see docs/nezuko-telephony-requirements.md.
 */
import { useCallback, useEffect, useState } from "react";

export interface NezukoSchedule {
  id: string;
  kind: string;
  title: string;
  notes: string;
  runsAt: string;
  timezone: string;
  repeat: string;
  endAt: string | null;
  consentVoice: boolean;
  consentBrowserCall: boolean;
  consentOutgoingCall: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  status: string;
  attempts: number;
}

interface Props {
  deviceToken: string;
}

const KIND_LABELS: Record<string, string> = {
  shopping_reminder: "Shopping reminder",
  product_follow_up: "Product follow-up",
  scheduled_conversation: "Scheduled conversation",
  call_invitation: "Browser-call invitation",
  outgoing_call: "Outgoing telephone call",
};

const STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  upcoming: "Paused",
  processing: "Processing",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const EMPTY_FORM = {
  kind: "shopping_reminder",
  title: "",
  notes: "",
  date: "",
  time: "09:00",
  timezone: "Africa/Lagos",
  repeat: "none",
  endDate: "",
  quietHoursStart: "22:00",
  quietHoursEnd: "07:00",
  consentVoice: false,
  consentBrowserCall: true,
  consentOutgoingCall: false,
};

export function NezukoSettings({ deviceToken }: Props) {
  const [schedules, setSchedules] = useState<NezukoSchedule[]>([]);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [voiceCallsEnabled, setVoiceCallsEnabled] = useState(true);
  const [browserCallsEnabled, setBrowserCallsEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [demo, setDemo] = useState(false);

  const post = useCallback(
    async (payload: Record<string, unknown>) => {
      const response = await fetch("/api/nezuko-schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, deviceToken }),
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return { ok: response.ok, json };
    },
    [deviceToken],
  );

  const refresh = useCallback(async () => {
    const { ok, json } = await post({ action: "list" });
    if (ok && json) {
      setSchedules((json.schedules as NezukoSchedule[]) ?? []);
      setDemo(Boolean(json.demo));
    }
  }, [post]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function createSchedule() {
    setBusy(true);
    setError("");
    const runsAt = form.date && form.time ? `${form.date}T${form.time}:00` : "";
    const { ok, json } = await post({
      action: "create",
      kind: form.kind,
      title: form.title,
      notes: form.notes,
      runsAt,
      timezone: form.timezone,
      repeat: form.repeat,
      endAt: form.endDate ? `${form.endDate}T23:59:00` : null,
      quietHoursStart: form.quietHoursStart,
      quietHoursEnd: form.quietHoursEnd,
      consentVoice: form.consentVoice,
      consentBrowserCall: form.consentBrowserCall,
      consentOutgoingCall: form.consentOutgoingCall,
    });
    setBusy(false);
    if (!ok || !json) {
      const errors = (json?.errors as string[] | undefined) ?? ["Could not save the schedule."];
      setError(errors.join(" "));
      return;
    }
    setForm({ ...EMPTY_FORM });
    await refresh();
  }

  async function transition(id: string, event: string) {
    setBusy(true);
    await post({ action: "transition", id, event });
    setBusy(false);
    await refresh();
  }

  async function remove(id: string) {
    setBusy(true);
    await post({ action: "delete", id });
    setBusy(false);
    await refresh();
  }

  return (
    <div className="nezuko-settings">
      {demo && (
        <p className="nezuko-settings-demo">
          Preview mode — schedules are held in this browser session only until the database is connected.
        </p>
      )}

      <h3>Your NEZUKO schedules</h3>
      {schedules.length === 0 ? (
        <p className="nezuko-empty-copy">No schedules yet. Create one below.</p>
      ) : (
        <ul className="nezuko-schedule-list">
          {schedules.map((schedule) => (
            <li key={schedule.id} className="nezuko-schedule">
              <div>
                <strong>{schedule.title}</strong>
                <small>
                  {KIND_LABELS[schedule.kind] ?? schedule.kind} · {new Date(schedule.runsAt).toLocaleString()}{" "}
                  ({schedule.timezone}) · {schedule.repeat}
                </small>
                <small>
                  Status: {STATUS_LABELS[schedule.status] ?? schedule.status}
                  {schedule.kind === "outgoing_call" && schedule.status === "scheduled"
                    ? " · waiting for telephony provider setup (never simulated)"
                    : ""}
                </small>
              </div>
              <div className="nezuko-schedule-actions">
                {schedule.status === "scheduled" && (
                  <button type="button" disabled={busy} onClick={() => void transition(schedule.id, "pause")}>
                    Pause
                  </button>
                )}
                {schedule.status === "upcoming" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void transition(schedule.id, "resume")}
                  >
                    Resume
                  </button>
                )}
                {!["completed", "cancelled"].includes(schedule.status) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void transition(schedule.id, "cancel")}
                  >
                    Cancel
                  </button>
                )}
                <button type="button" disabled={busy} onClick={() => void remove(schedule.id)}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h3>Notifications &amp; calls</h3>
      <label className="nezuko-switch">
        <input
          type="checkbox"
          checked={voiceCallsEnabled}
          onChange={(event) => setVoiceCallsEnabled(event.target.checked)}
        />
        Voice calls enabled
      </label>
      <label className="nezuko-switch">
        <input
          type="checkbox"
          checked={browserCallsEnabled}
          onChange={(event) => setBrowserCallsEnabled(event.target.checked)}
        />
        Browser-call invitations enabled
      </label>

      <h3>Create a schedule</h3>
      <div className="nezuko-schedule-form">
        <label>
          Type
          <select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option
                key={value}
                value={value}
                disabled={value === "outgoing_call" && !form.consentOutgoingCall}
              >
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Title
          <input
            value={form.title}
            maxLength={120}
            placeholder="e.g. Shopping for new headphones"
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
        </label>
        <div className="nezuko-schedule-row">
          <label>
            Date
            <input
              type="date"
              value={form.date}
              onChange={(event) => setForm({ ...form, date: event.target.value })}
            />
          </label>
          <label>
            Time
            <input
              type="time"
              value={form.time}
              onChange={(event) => setForm({ ...form, time: event.target.value })}
            />
          </label>
        </div>
        <label>
          Timezone
          <input
            value={form.timezone}
            onChange={(event) => setForm({ ...form, timezone: event.target.value })}
          />
        </label>
        <div className="nezuko-schedule-row">
          <label>
            Repeat
            <select
              value={form.repeat}
              onChange={(event) => setForm({ ...form, repeat: event.target.value })}
            >
              <option value="none">Does not repeat</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          {form.repeat !== "none" && (
            <label>
              Ends on
              <input
                type="date"
                value={form.endDate}
                onChange={(event) => setForm({ ...form, endDate: event.target.value })}
              />
            </label>
          )}
        </div>
        <div className="nezuko-schedule-row">
          <label>
            Quiet hours from
            <input
              type="time"
              value={form.quietHoursStart}
              onChange={(event) => setForm({ ...form, quietHoursStart: event.target.value })}
            />
          </label>
          <label>
            to
            <input
              type="time"
              value={form.quietHoursEnd}
              onChange={(event) => setForm({ ...form, quietHoursEnd: event.target.value })}
            />
          </label>
        </div>
        {(form.kind === "call_invitation" || form.kind === "scheduled_conversation") && (
          <label className="nezuko-switch">
            <input
              type="checkbox"
              checked={form.consentBrowserCall}
              onChange={(event) => setForm({ ...form, consentBrowserCall: event.target.checked })}
            />
            I agree to be invited to voice conversations at this time
          </label>
        )}
        {form.kind === "outgoing_call" && (
          <label className="nezuko-switch">
            <input
              type="checkbox"
              checked={form.consentOutgoingCall}
              onChange={(event) => setForm({ ...form, consentOutgoingCall: event.target.checked })}
            />
            I consent to a real telephone call at this time (only once a telephony provider is configured —
            never faked)
          </label>
        )}
        {error && <p className="nezuko-error">{error}</p>}
        <button
          type="button"
          className="nezuko-settings-save"
          disabled={busy || !form.title.trim() || !form.date}
          onClick={() => void createSchedule()}
        >
          {busy ? "Saving…" : "Save schedule"}
        </button>
      </div>
    </div>
  );
}

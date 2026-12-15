import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

/**
 * Regression tests for NEZUKO voice-session persistence and AI-usage analytics
 * (migration 013). The Supabase admin client is faked at the module boundary so
 * every test can inspect exactly what would be written — and prove that no raw
 * device token or conversation content ever reaches the analytics tables.
 */

interface FakeWrite {
  table: string;
  op: "insert" | "update" | "delete" | "select-one";
  row: Record<string, unknown> | null;
  patch: Record<string, unknown> | null;
  eq: Record<string, unknown>;
}

const fake = vi.hoisted(() => {
  const state = {
    selectRow: null as Record<string, unknown> | null,
    readError: null as { code?: string; message?: string } | null,
    insertError: null as { code?: string; message?: string } | null,
    updateError: null as { code?: string; message?: string } | null,
    writes: [] as FakeWrite[],
    insertThrows: false,
  };

  function builder(table: string) {
    const record: FakeWrite = { table, op: "select-one", row: null, patch: null, eq: {} };
    const b: Record<string, unknown> = {};
    const keep = () => b;
    b.select = keep;
    b.eq = (key: string, value: unknown) => {
      record.eq[key] = value;
      return b;
    };
    b.maybeSingle = () => {
      record.op = "select-one";
      state.writes.push(record);
      return b;
    };
    b.insert = (row: Record<string, unknown>) => {
      record.op = "insert";
      record.row = row;
      state.writes.push(record);
      return b;
    };
    b.update = (patch: Record<string, unknown>) => {
      record.op = "update";
      record.patch = patch;
      state.writes.push(record);
      return b;
    };
    b.delete = () => {
      record.op = "delete";
      state.writes.push(record);
      return b;
    };
    b.abortSignal = keep;
    b.then = (onFulfilled?: unknown, onRejected?: unknown) => {
      if (state.insertThrows && record.op === "insert") {
        return Promise.reject(new Error("connection lost")).then(onFulfilled as never, onRejected as never);
      }
      let response: { data: unknown; error: unknown } = { data: null, error: null };
      if (record.op === "select-one") response = { data: state.selectRow, error: state.readError };
      else if (record.op === "insert") response = { data: null, error: state.insertError };
      else if (record.op === "update") response = { data: null, error: state.updateError };
      return Promise.resolve(response).then(onFulfilled as never, onRejected as never);
    };
    return b;
  }

  return {
    state,
    admin: { from: (table: string) => builder(table) },
    reset() {
      state.selectRow = null;
      state.readError = null;
      state.insertError = null;
      state.updateError = null;
      state.insertThrows = false;
      state.writes = [];
    },
  };
});

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdminClient: () => fake.admin,
  isSupabaseConfigured: () => true,
  verifyAuthenticatedUser: async () => null,
  getSupabaseServerClient: () => null,
  getActiveShippingZones: async () => [],
}));

const DEVICE_TOKEN = "device-token-abcdefghijklmnop";
const SESSION_ID = "11111111-2222-4333-8444-555555555555";

async function loadAnalytics() {
  vi.resetModules();
  return import("@/lib/assistant-analytics");
}

beforeEach(() => {
  fake.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("device token hashing", () => {
  it("stores only a SHA-256 hash, never the raw token", async () => {
    const { hashDeviceToken } = await loadAnalytics();
    const hash = hashDeviceToken(DEVICE_TOKEN);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain(DEVICE_TOKEN);
    expect(hash).toBe(createHash("sha256").update(DEVICE_TOKEN, "utf8").digest("hex"));
  });
});

describe("voice session lifecycle", () => {
  it("records an offered invitation with hashed device token and no consent", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "offered",
      deviceToken: DEVICE_TOKEN,
    });
    expect(status).toBe("recorded");
    const insert = fake.state.writes.find((w) => w.op === "insert");
    expect(insert?.table).toBe("ai_voice_sessions");
    expect(insert?.row?.state).toBe("offered");
    expect(insert?.row?.recording_consented).toBe(false);
    expect(String(insert?.row?.device_token_hash)).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(insert)).not.toContain(DEVICE_TOKEN);
  });

  it("records a decline from the offered state without marking it ignored", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    fake.state.selectRow = { state: "offered", answered_at: null };
    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "declined",
      deviceToken: DEVICE_TOKEN,
    });
    expect(status).toBe("recorded");
    const update = fake.state.writes.find((w) => w.op === "update");
    expect(update?.patch?.state).toBe("declined");
    expect(update?.eq?.state).toBe("offered");
  });

  it("records an ignored invitation as ignored, never as declined", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    fake.state.selectRow = { state: "offered", answered_at: null };
    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "ignored",
      deviceToken: DEVICE_TOKEN,
    });
    expect(status).toBe("recorded");
    const update = fake.state.writes.find((w) => w.op === "update");
    expect(update?.patch?.state).toBe("ignored");
    expect(update?.patch?.state).not.toBe("declined");
  });

  it("marks a session answered only when the customer answers", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    fake.state.selectRow = { state: "offered", answered_at: null };
    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "answered",
      deviceToken: DEVICE_TOKEN,
    });
    expect(status).toBe("recorded");
    const update = fake.state.writes.find((w) => w.op === "update");
    expect(update?.patch?.state).toBe("answered");
    expect(String(update?.patch?.answered_at)).toBeTruthy();
  });

  it("records an end with a non-negative duration", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    fake.state.selectRow = {
      state: "answered",
      answered_at: new Date(Date.now() - 5000).toISOString(),
    };
    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "ended",
      deviceToken: DEVICE_TOKEN,
    });
    expect(status).toBe("recorded");
    const update = fake.state.writes.find((w) => w.op === "update");
    expect(update?.patch?.state).toBe("ended");
    expect(Number(update?.patch?.duration_seconds)).toBeGreaterThanOrEqual(0);
    expect(String(update?.patch?.ended_at)).toBeTruthy();
  });

  it("records a failure with its key-free reason", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    fake.state.selectRow = { state: "answered", answered_at: new Date().toISOString() };
    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "failed",
      deviceToken: DEVICE_TOKEN,
      failureReason: "microphone-blocked",
    });
    expect(status).toBe("recorded");
    const update = fake.state.writes.find((w) => w.op === "update");
    expect(update?.patch?.state).toBe("failed");
    expect(update?.patch?.failure_reason).toBe("microphone-blocked");
  });

  it("is idempotent: duplicate events and regressions write nothing", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();

    // Duplicate "offered" (StrictMode double-effect): row already exists.
    fake.state.selectRow = { state: "offered", answered_at: null };
    expect(
      await recordVoiceSessionEvent({ sessionId: SESSION_ID, event: "offered", deviceToken: DEVICE_TOKEN }),
    ).toBe("ignored");

    // Duplicate "answered" after the call is already live.
    fake.state.selectRow = { state: "answered", answered_at: new Date().toISOString() };
    expect(
      await recordVoiceSessionEvent({ sessionId: SESSION_ID, event: "answered", deviceToken: DEVICE_TOKEN }),
    ).toBe("ignored");

    // A late "ended" after the session already ended must not rewrite it.
    fake.state.selectRow = { state: "ended", answered_at: new Date().toISOString() };
    expect(
      await recordVoiceSessionEvent({ sessionId: SESSION_ID, event: "ended", deviceToken: DEVICE_TOKEN }),
    ).toBe("ignored");

    expect(fake.state.writes.filter((w) => w.op === "insert" || w.op === "update")).toHaveLength(0);
  });

  it("treats a racing duplicate insert as a benign no-op", async () => {
    const { recordVoiceSessionEvent } = await loadAnalytics();
    fake.state.insertError = { code: "23505", message: "duplicate key" };
    expect(
      await recordVoiceSessionEvent({ sessionId: SESSION_ID, event: "offered", deviceToken: DEVICE_TOKEN }),
    ).toBe("ignored");
  });
});

describe("missing migration 013", () => {
  it("drops the event with a clear diagnostic instead of crashing or pretending", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { recordVoiceSessionEvent, resetAnalyticsDiagnosticsForTests } = await loadAnalytics();
    resetAnalyticsDiagnosticsForTests();
    fake.state.readError = { code: "42P01", message: 'relation "public.ai_voice_sessions" does not exist' };

    const status = await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "offered",
      deviceToken: DEVICE_TOKEN,
    });
    expect(status).toBe("dropped");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/NOT APPLIED/));
  });

  it("returns false when a usage row cannot be written", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { recordAiUsageEvent, resetAnalyticsDiagnosticsForTests } = await loadAnalytics();
    resetAnalyticsDiagnosticsForTests();
    fake.state.insertError = { code: "42P01", message: "relation does not exist" };

    await expect(recordAiUsageEvent({ task: "chat", provider: "nvidia", ok: true })).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/NOT APPLIED/));
  });
});

describe("ai usage events", () => {
  it("records provider success with tokens only when the provider supplied them", async () => {
    const { recordAiUsageEvent } = await loadAnalytics();
    await recordAiUsageEvent({
      task: "chat",
      provider: "nvidia",
      model: "some-model",
      ok: true,
      latencyMs: 321,
      promptTokens: 10,
      completionTokens: 20,
      totalTokens: 30,
      requestId: SESSION_ID,
    });
    const row = fake.state.writes.find((w) => w.op === "insert")?.row;
    expect(row?.ok).toBe(true);
    expect(row?.status_code).toBeNull();
    expect(row?.prompt_tokens).toBe(10);
    expect(row?.total_tokens).toBe(30);
    expect(row?.request_id).toBe(SESSION_ID);

    fake.state.writes = [];
    await recordAiUsageEvent({ task: "chat", provider: "groq", ok: true, latencyMs: 50 });
    const noTokens = fake.state.writes.find((w) => w.op === "insert")?.row;
    expect(noTokens?.prompt_tokens).toBeNull();
    expect(noTokens?.total_tokens).toBeNull();
  });

  it("records provider failure with HTTP status and the safe reason", async () => {
    const { recordAiUsageEvent } = await loadAnalytics();
    await recordAiUsageEvent({
      task: "chat",
      provider: "openrouter",
      ok: false,
      statusCode: 429,
      reason: "HTTP 429 — rate limited",
      latencyMs: 12,
    });
    const row = fake.state.writes.find((w) => w.op === "insert")?.row;
    expect(row?.ok).toBe(false);
    expect(row?.status_code).toBe(429);
    expect(row?.reason).toBe("HTTP 429 — rate limited");
    expect(row?.prompt_tokens).toBeNull();
  });

  it("never writes conversation content, prompts, keys, or raw device tokens", async () => {
    const { recordAiUsageEvent, recordVoiceSessionEvent } = await loadAnalytics();
    await recordAiUsageEvent({
      task: "chat",
      provider: "nvidia",
      ok: false,
      statusCode: 500,
      reason: "HTTP 500 — provider outage",
    });
    await recordVoiceSessionEvent({
      sessionId: SESSION_ID,
      event: "answered",
      deviceToken: DEVICE_TOKEN,
      ttsModel: "s3-pro-free",
    });

    for (const write of fake.state.writes) {
      const serialized = JSON.stringify(write);
      expect(serialized).not.toContain(DEVICE_TOKEN);
      // No column holds message bodies, prompts, transcripts or audio.
      expect(serialized).not.toMatch(/"(content|message|prompt|prompt_text|transcript|audio|api_key)"\s*:/);
    }
  });

  it("survives a throwing insert without propagating the error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { recordAiUsageEvent } = await loadAnalytics();
    fake.state.insertThrows = true;
    await expect(recordAiUsageEvent({ task: "chat", provider: "nvidia", ok: true })).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe("voice-session API route", () => {
  async function post(payload: Record<string, unknown>) {
    const { POST } = await import("@/app/api/assistant/voice-session/route");
    const { NextRequest } = await import("next/server");
    return POST(
      new NextRequest("http://test.local/api/assistant/voice-session", {
        method: "POST",
        body: JSON.stringify(payload),
        headers: { "Content-Type": "application/json" },
      }),
    );
  }

  it("accepts a lifecycle event and reports the truth about persistence", async () => {
    const response = await post({
      deviceToken: DEVICE_TOKEN,
      sessionId: SESSION_ID,
      event: "offered",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, recorded: true });
  });

  it("reports recorded false when the analytics tables are missing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.state.readError = { code: "42P01", message: "relation does not exist" };
    const response = await post({
      deviceToken: DEVICE_TOKEN,
      sessionId: SESSION_ID,
      event: "offered",
    });
    await expect(response.json()).resolves.toEqual({
      ok: false,
      recorded: false,
      reason: "analytics-unavailable",
    });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/NOT APPLIED/));
  });

  it("rejects malformed payloads without writing anything", async () => {
    const badToken = await post({ deviceToken: "short", sessionId: SESSION_ID, event: "offered" });
    expect(badToken.status).toBe(400);
    const badEvent = await post({ deviceToken: DEVICE_TOKEN, sessionId: SESSION_ID, event: "exploded" });
    expect(badEvent.status).toBe(400);
    const badId = await post({ deviceToken: DEVICE_TOKEN, sessionId: "not-a-uuid", event: "offered" });
    expect(badId.status).toBe(400);
    expect(fake.state.writes).toHaveLength(0);
  });
});

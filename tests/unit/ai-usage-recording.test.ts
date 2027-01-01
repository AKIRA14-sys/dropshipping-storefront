import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Provider-attempt analytics: every real adapter call (success, failure, and
 * fallback) must leave one `ai_usage_events` row sharing the request id — and
 * analytics write failures must never stop NEZUKO from answering.
 *
 * Adapters talk to the network through fetch, so tests stub fetch per host,
 * exactly like ai-engine.test.ts. The Supabase admin client is faked so the
 * written rows can be inspected.
 */

const ENV_KEYS = [
  "NVIDIA_API_KEY",
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "AI_ENABLE_GROQ",
  "FISH_API_KEY",
  "FISH_TTS_MODEL",
] as const;

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

const fake = vi.hoisted(() => {
  const state = {
    inserts: [] as { table: string; row: Record<string, unknown> }[],
    insertError: null as { code?: string; message?: string } | null,
    insertThrows: false,
  };
  const admin = {
    from(table: string) {
      const b: Record<string, unknown> = {};
      const keep = () => b;
      b.select = keep;
      b.eq = keep;
      b.not = keep;
      b.order = keep;
      b.limit = keep;
      b.maybeSingle = () => b;
      b.insert = (row: Record<string, unknown>) => {
        state.inserts.push({ table, row });
        return b;
      };
      b.update = keep;
      b.delete = keep;
      b.abortSignal = keep;
      b.then = (onFulfilled?: unknown, onRejected?: unknown) => {
        if (state.insertThrows)
          return Promise.reject(new Error("connection lost")).then(onFulfilled as never, onRejected as never);
        return Promise.resolve({ data: null, error: state.insertError }).then(
          onFulfilled as never,
          onRejected as never,
        );
      };
      return b;
    },
  };
  return {
    state,
    admin,
    reset() {
      state.inserts = [];
      state.insertError = null;
      state.insertThrows = false;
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

const REQUEST_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function okChatResponse(content = "pong") {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
      model: "resolved-free-model",
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    }),
    { status: 200 },
  );
}

function stubFetchByHost(handlers: { match: string; response: () => Response }[]) {
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const hit = handlers.find((handler) => url.includes(handler.match));
    return hit ? hit.response() : new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

async function loadEngine() {
  vi.resetModules();
  return import("@/lib/ai-engine");
}

beforeEach(() => {
  clearEnv();
  fake.reset();
  process.env.NVIDIA_API_KEY = "test-key";
  process.env.OPENROUTER_API_KEY = "test-key";
});

afterEach(() => {
  clearEnv();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provider usage analytics", () => {
  it("records a successful provider call with tokens and the request id", async () => {
    stubFetchByHost([{ match: "openrouter", response: () => okChatResponse() }]);
    const { runAiTask } = await loadEngine();

    const result = await runAiTask({
      task: "chat",
      messages: [{ role: "user", content: "ping" }],
      prefer: ["openrouter"],
      requestId: REQUEST_ID,
    });

    expect(result.ok).toBe(true);
    const rows = fake.state.inserts.filter((entry) => entry.table === "ai_usage_events");
    expect(rows).toHaveLength(1);
    expect(rows[0].row.ok).toBe(true);
    expect(rows[0].row.provider).toBe("openrouter");
    expect(rows[0].row.model).toBe("resolved-free-model");
    expect(rows[0].row.prompt_tokens).toBe(5);
    expect(rows[0].row.total_tokens).toBe(7);
    expect(rows[0].row.request_id).toBe(REQUEST_ID);
    expect(rows[0].row.latency_ms).toBeGreaterThanOrEqual(0);
    // No prompts, completions, or keys in the analytics row.
    expect(JSON.stringify(rows[0].row)).not.toMatch(/"(content|message|prompt_text)"\s*:/);
    expect(JSON.stringify(rows[0].row)).not.toContain("test-key");
  });

  it("records a failed provider call with HTTP status and safe reason", async () => {
    // Only NVIDIA is configured: one real attempt, one row, no fallback noise.
    delete process.env.OPENROUTER_API_KEY;
    stubFetchByHost([{ match: "nvidia", response: () => new Response("nope", { status: 401 }) }]);
    const { runAiTask } = await loadEngine();

    const result = await runAiTask({
      task: "chat",
      messages: [{ role: "user", content: "ping" }],
      prefer: ["nvidia"],
      requestId: REQUEST_ID,
    });

    expect(result.ok).toBe(false);
    const rows = fake.state.inserts.filter((entry) => entry.table === "ai_usage_events");
    expect(rows).toHaveLength(1);
    expect(rows[0].row.ok).toBe(false);
    expect(rows[0].row.status_code).toBe(401);
    expect(String(rows[0].row.reason)).toContain("401");
    expect(rows[0].row.prompt_tokens).toBeNull();
  });

  it("records every fallback attempt under one request id", async () => {
    stubFetchByHost([
      { match: "nvidia", response: () => new Response("nope", { status: 401 }) },
      { match: "openrouter", response: () => okChatResponse("hello") },
    ]);
    const { runAiTask } = await loadEngine();

    const result = await runAiTask({
      task: "chat",
      messages: [{ role: "user", content: "ping" }],
      prefer: ["nvidia", "openrouter"],
      requestId: REQUEST_ID,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toBe("hello");
    const rows = fake.state.inserts.filter((entry) => entry.table === "ai_usage_events");
    expect(rows).toHaveLength(2);
    expect(rows[0].row.ok).toBe(false);
    expect(rows[0].row.provider).toBe("nvidia");
    expect(rows[1].row.ok).toBe(true);
    expect(rows[1].row.provider).toBe("openrouter");
    for (const entry of rows) expect(entry.row.request_id).toBe(REQUEST_ID);
  });

  it("keeps answering when the analytics write fails", async () => {
    stubFetchByHost([{ match: "openrouter", response: () => okChatResponse("still here") }]);
    fake.state.insertThrows = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { runAiTask } = await loadEngine();

    const result = await runAiTask({
      task: "chat",
      messages: [{ role: "user", content: "ping" }],
      prefer: ["openrouter"],
      requestId: REQUEST_ID,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toBe("still here");
    // Analytics is off the critical path now, so the failure is reported after
    // the reply resolves. Flush one macrotask before checking the report.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe("Fish Audio usage analytics", () => {
  it("records an unavailable TTS service and still answers with a clear error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/assistant/tts/route");

    const response = await POST(
      new Request("http://test.local/api/assistant/tts", {
        method: "POST",
        body: JSON.stringify({ text: "Hello there" }),
        headers: { "Content-Type": "application/json" },
      }),
    );

    expect(response.status).toBe(501);
    const payload = (await response.json()) as { code?: string };
    expect(payload.code).toBe("tts_unconfigured");
    const rows = fake.state.inserts.filter((entry) => entry.table === "ai_usage_events");
    expect(rows).toHaveLength(1);
    expect(rows[0].row.task).toBe("tts");
    expect(rows[0].row.provider).toBe("fish-audio");
    expect(rows[0].row.ok).toBe(false);
    expect(rows[0].row.reason).toBe("unconfigured");
    // The spoken text never reaches analytics.
    expect(JSON.stringify(rows[0].row)).not.toContain("Hello there");
    errorSpy.mockRestore();
  });

  it("still returns the TTS error when the analytics write also fails", async () => {
    fake.state.insertThrows = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/assistant/tts/route");

    const response = await POST(
      new Request("http://test.local/api/assistant/tts", {
        method: "POST",
        body: JSON.stringify({ text: "Hello there" }),
        headers: { "Content-Type": "application/json" },
      }),
    );

    expect(response.status).toBe(501);
    await expect(response.json()).resolves.toMatchObject({ code: "tts_unconfigured" });
  });
});

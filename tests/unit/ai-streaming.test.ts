import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Streaming, cancellation, failover and timeouts through the real engine and
 * the real OpenAI-compatible adapter. Only `fetch` is faked. The fake follows
 * fetch's contract: aborting the request signal errors the body stream, and the
 * SSE bytes arrive in small, split pieces.
 */

const ENV_KEYS = ["NVIDIA_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "AI_ENABLE_GROQ", "AI_ALLOW_PAID"];

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.NVIDIA_API_KEY = "nvapi-test-key";
  process.env.OPENROUTER_API_KEY = "sk-or-test-key";
});

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function loadEngine() {
  vi.resetModules();
  return import("@/lib/ai-engine");
}

const deltaEvent = (content: string) => JSON.stringify({ choices: [{ delta: { content } }] });

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

/** An SSE response whose bytes arrive in `pieceSize` slices, then end (or error). */
function sseResponse(
  events: string[],
  init: { pieceSize?: number; errorAfter?: boolean; signal?: AbortSignal; hold?: boolean } = {},
): Response {
  const wire = events.map((event) => `data: ${event}\n\n`).join("");
  const pieces: string[] = [];
  const size = init.pieceSize ?? 7;
  for (let index = 0; index < wire.length; index += size) pieces.push(wire.slice(index, index + size));

  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      // A dropped connection arrives after the bytes already sent. Erroring in
      // the same tick would discard the queued chunks, as the streams spec does.
      if (init.errorAfter) setTimeout(() => controller.error(new Error("socket reset")), 5);
      else if (!init.hold) controller.close();
    },
  });
  init.signal?.addEventListener("abort", () => controllerRef?.error(abortError()), { once: true });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function jsonResponse(content: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], model: "m" }), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

type Handler = (init: RequestInit) => Response | Promise<Response>;

/** Routes fetch by host and records calls so tests can assert on them. */
function routeFetch(routes: { nvidia: Handler; openrouter?: Handler }) {
  const calls: { host: string; body: Record<string, unknown> }[] = [];
  const stub = vi.fn(async (url: string, init: RequestInit) => {
    const host = url.includes("openrouter") ? "openrouter" : "nvidia";
    calls.push({ host, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const handler = host === "nvidia" ? routes.nvidia : (routes.openrouter ?? (() => jsonResponse("fallback")));
    return handler(init);
  });
  vi.stubGlobal("fetch", stub);
  return {
    calls,
    count: (host: "nvidia" | "openrouter") => calls.filter((call) => call.host === host).length,
  };
}

const messages = [{ role: "user" as const, content: "Do you have a blender?" }];

describe("provider streaming", () => {
  it("streams deltas across split SSE chunks and returns the full reply", async () => {
    const fetchCalls = routeFetch({
      nvidia: () => sseResponse([deltaEvent("Yes, "), deltaEvent("we have "), deltaEvent("one."), "[DONE]"], { pieceSize: 5 }),
    });
    const engine = await loadEngine();
    const seen: string[] = [];

    const result = await engine.runAiTask({
      task: "chat",
      messages,
      prefer: ["nvidia"],
      onDelta: (text) => seen.push(text),
    });

    expect(result.ok).toBe(true);
    expect(result.content).toBe("Yes, we have one.");
    expect(seen.join("")).toBe("Yes, we have one.");
    expect(seen.length).toBeGreaterThan(1);
    expect(result.streamed).toBe(true);
    expect(fetchCalls.calls[0].body.stream).toBe(true);
  });

  it("still delivers the reply once when the provider ignores stream and answers with JSON", async () => {
    routeFetch({ nvidia: () => jsonResponse("Plain answer.") });
    const engine = await loadEngine();
    const seen: string[] = [];

    const result = await engine.runAiTask({
      task: "chat",
      messages,
      prefer: ["nvidia"],
      onDelta: (text) => seen.push(text),
    });

    expect(result.ok).toBe(true);
    expect(seen).toEqual(["Plain answer."]);
    expect(result.streamed).toBe(true);
  });

  it("sends stream:false and no onDelta when the caller did not ask to stream", async () => {
    const fetchCalls = routeFetch({ nvidia: () => jsonResponse("ok") });
    const engine = await loadEngine();

    const result = await engine.runAiTask({ task: "chat", messages, prefer: ["nvidia"] });

    expect(result.ok).toBe(true);
    expect(fetchCalls.calls[0].body.stream).toBe(false);
    expect(result.streamed).toBe(false);
  });
});

describe("cancellation", () => {
  it("stops a stream mid-reply when the caller cancels, with no failover", async () => {
    const fetchCalls = routeFetch({
      nvidia: (init) => sseResponse([deltaEvent("Hel"), deltaEvent("lo"), "[DONE]"], { hold: true, signal: init.signal as AbortSignal, pieceSize: 500 }),
    });
    const engine = await loadEngine();
    const controller = new AbortController();

    const result = await engine.runAiTask({
      task: "chat",
      messages,
      prefer: ["nvidia", "openrouter"],
      signal: controller.signal,
      onDelta: () => controller.abort(),
    });

    expect(result.ok).toBe(false);
    expect(result.cancelled).toBe(true);
    expect(result.reason).toBe("Cancelled.");
    expect(fetchCalls.count("openrouter")).toBe(0);
    expect(fetchCalls.count("nvidia")).toBe(1);
  });

  it("makes no provider call at all when the signal is already aborted", async () => {
    const fetchCalls = routeFetch({ nvidia: () => jsonResponse("ok") });
    const engine = await loadEngine();
    const controller = new AbortController();
    controller.abort();

    const result = await engine.runAiTask({ task: "chat", messages, prefer: ["nvidia"], signal: controller.signal });

    expect(result.cancelled).toBe(true);
    expect(fetchCalls.calls).toHaveLength(0);
  });
});

describe("fallback and retry", () => {
  it("retries a 500 once on the same provider, then fails over", async () => {
    const fetchCalls = routeFetch({
      nvidia: () => new Response("upstream down", { status: 500 }),
      openrouter: () => jsonResponse("from openrouter"),
    });
    const engine = await loadEngine();

    const result = await engine.runAiTask({ task: "chat", messages, prefer: ["nvidia", "openrouter"] });

    expect(result.ok).toBe(true);
    expect(result.provider).toBe("openrouter");
    expect(fetchCalls.count("nvidia")).toBe(2);
    expect(fetchCalls.count("openrouter")).toBe(1);
  });

  it("does not retry a rejected key (401); it fails over at once", async () => {
    const fetchCalls = routeFetch({
      nvidia: () => new Response("bad key", { status: 401 }),
      openrouter: () => jsonResponse("from openrouter"),
    });
    const engine = await loadEngine();

    const result = await engine.runAiTask({ task: "chat", messages, prefer: ["nvidia", "openrouter"] });

    expect(result.provider).toBe("openrouter");
    expect(fetchCalls.count("nvidia")).toBe(1);
  });

  it("does not fail over after text has already streamed, so the customer never sees a repeat", async () => {
    const fetchCalls = routeFetch({
      nvidia: () => sseResponse([deltaEvent("Yes, we do.")], { errorAfter: true, pieceSize: 500 }),
      openrouter: () => jsonResponse("should not be called"),
    });
    const engine = await loadEngine();
    const seen: string[] = [];

    const result = await engine.runAiTask({
      task: "chat",
      messages,
      prefer: ["nvidia", "openrouter"],
      onDelta: (text) => seen.push(text),
    });

    expect(result.ok).toBe(false);
    expect(result.streamed).toBe(true);
    expect(result.reason).toMatch(/interrupted/i);
    expect(seen.join("")).toBe("Yes, we do.");
    expect(fetchCalls.count("openrouter")).toBe(0);
    expect(fetchCalls.count("nvidia")).toBe(1);
  });

  it("treats an empty stream as a failure and fails over", async () => {
    routeFetch({
      nvidia: () => sseResponse(["[DONE]"]),
      openrouter: () => jsonResponse("recovered"),
    });
    const engine = await loadEngine();

    const result = await engine.runAiTask({ task: "chat", messages, prefer: ["nvidia", "openrouter"] });

    expect(result.ok).toBe(true);
    expect(result.content).toBe("recovered");
  });
});

describe("timeouts", () => {
  it("gives a hung provider only part of the budget, then fails over without retrying it", async () => {
    vi.useFakeTimers();
    const fetchCalls = routeFetch({
      // Never answers. Only the abort (from the timeout) ends it.
      nvidia: (init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(abortError()), { once: true });
        }),
      openrouter: () => jsonResponse("on time"),
    });
    const engine = await loadEngine();

    const pending = engine.runAiTask({ task: "chat", messages, prefer: ["nvidia", "openrouter"], timeoutMs: 13_000 });
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await pending;

    expect(result.ok).toBe(true);
    expect(result.provider).toBe("openrouter");
    expect(fetchCalls.count("nvidia")).toBe(1);
    expect(fetchCalls.count("openrouter")).toBe(1);
    expect(engine.getEngineMetrics().timeouts).toBe(1);
    expect(engine.getEngineMetrics().fallbacks).toBe(1);
  });

  it("counts cancelled runs in the metrics", async () => {
    routeFetch({ nvidia: () => jsonResponse("unused") });
    const engine = await loadEngine();
    const controller = new AbortController();
    controller.abort();

    await engine.runAiTask({ task: "chat", messages, prefer: ["nvidia"], signal: controller.signal });

    expect(engine.getEngineMetrics().cancelled).toBe(1);
  });
});

describe("route description", () => {
  it("reports the first eligible provider and whether it streams, without any key", async () => {
    routeFetch({ nvidia: () => jsonResponse("ok") });
    const engine = await loadEngine();

    const route = engine.describeActiveRoute("chat");

    expect(route.provider).not.toBeNull();
    expect(route.streaming).toBe(true);
    expect(JSON.stringify(engine.describeEngine())).not.toContain("nvapi-test-key");
  });
});

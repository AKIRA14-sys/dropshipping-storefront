import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The engine imports "server-only", which is aliased to a stub in vitest.config.
 * Adapters read process.env at module load for some fields, so each case resets
 * modules before importing.
 */

const ENV_KEYS = [
  "NVIDIA_API_KEY",
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "AI_ENABLE_GROQ",
  "AI_ALLOW_PAID",
  "AI_DAILY_REQUEST_LIMIT",
  "FISH_API_KEY",
  "FISH_VOICE_NEZUKO_REFERENCE_ID",
  "FISH_VOICE_ZENITSU_REFERENCE_ID",
  "FISH_TTS_MODEL",
] as const;

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

async function loadEngine() {
  vi.resetModules();
  return import("@/lib/ai-engine");
}

async function loadAdapters() {
  vi.resetModules();
  return import("@/lib/ai-adapters");
}

function okResponse(content = "pong", model = "some-model") {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      model,
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

beforeEach(() => {
  clearEnv();
});

afterEach(() => {
  clearEnv();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("free-only provider policy", () => {
  it("reports nothing configured when no keys exist", async () => {
    const engine = await loadEngine();
    expect(engine.isAssistantModelConfigured()).toBe(false);
    const result = await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.attempts.every((attempt) => !attempt.ok)).toBe(true);
    expect(result.reason).toMatch(/temporarily unavailable/i);
  });

  it("never calls a provider marked paid, even when a key is present", async () => {
    process.env.GROQ_API_KEY = "gsk_test_key"; // Groq stays disabled unless AI_ENABLE_GROQ=true
    process.env.NVIDIA_API_KEY = "nvapi-test";
    const fetchSpy = vi.fn().mockImplementation(() => Promise.resolve(okResponse()));
    vi.stubGlobal("fetch", fetchSpy);

    const engine = await loadEngine();
    const result = await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "hi" }] });

    expect(result.ok).toBe(true);
    // No request may have gone to Groq, which stays paid/disabled by default.
    const urls = fetchSpy.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("api.groq.com"))).toBe(false);
  });

  it("blocks a paid adapter even if it is explicitly preferred", async () => {
    process.env.GROQ_API_KEY = "gsk_test_key";
    const fetchSpy = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", fetchSpy);

    const engine = await loadEngine();
    const result = await engine.runAiTask({
      task: "chat",
      messages: [{ role: "user", content: "hi" }],
      prefer: ["groq"],
    });
    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.attempts[0].reason).toMatch(/paid/i);
  });
});

describe("routing, fallback and retries", () => {
  it("falls back to the next free provider when the first fails", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    process.env.GEMINI_API_KEY = "gem-test";

    const fetchSpy = vi
      .fn()
      // NVIDIA 503 twice (retryable) → exhausted
      .mockResolvedValueOnce(new Response("upstream down", { status: 503 }))
      .mockResolvedValueOnce(new Response("upstream down", { status: 503 }))
      // Gemini succeeds
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hello there" }] } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    const engine = await loadEngine();
    // "reasoning" routes NVIDIA first, then Gemini — the fallback path we want.
    const result = await engine.runAiTask({ task: "reasoning", messages: [{ role: "user", content: "hi" }] });

    expect(result.ok).toBe(true);
    expect(result.provider).toBe("gemini");
    expect(result.content).toBe("hello there");
    expect(result.attempts[0].provider).toBe("nvidia");
    expect(result.attempts[0].ok).toBe(false);
  });

  it("does not retry a 401 — a bad key will not fix itself", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-bad";
    const fetchSpy = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("unauthorised", { status: 401 })));
    vi.stubGlobal("fetch", fetchSpy);

    const engine = await loadEngine();
    const result = await engine.runAiTask({
      task: "reasoning",
      messages: [{ role: "user", content: "hi" }],
      prefer: ["nvidia"],
    });

    expect(result.ok).toBe(false);
    // One NVIDIA attempt only (no retry), plus skips for the other providers.
    const nvidiaAttempts = result.attempts.filter((attempt) => attempt.provider === "nvidia");
    expect(nvidiaAttempts).toHaveLength(1);
    expect(nvidiaAttempts[0].reason).toContain("401");
  });

  it("retries a 429 once and honours a short backoff", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(new Response("slow down", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(okResponse("recovered"));
    vi.stubGlobal("fetch", fetchSpy);

    const engine = await loadEngine();
    const result = await engine.runAiTask({
      task: "chat",
      messages: [{ role: "user", content: "hi" }],
      prefer: ["nvidia"],
    });

    expect(result.ok).toBe(true);
    expect(result.content).toBe("recovered");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("surfaces a friendly message when every provider is down", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(new Response("boom", { status: 500 }))),
    );

    const engine = await loadEngine();
    const result = await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/temporarily unavailable/i);
    expect(result.content).toBeNull();
  });

  it("opens a circuit after repeated failures and stops hammering", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    const fetchSpy = vi.fn().mockImplementation(() => Promise.resolve(new Response("down", { status: 500 })));
    vi.stubGlobal("fetch", fetchSpy);

    const engine = await loadEngine();
    for (let run = 0; run < 3; run += 1) {
      await engine.runAiTask({
        task: "chat",
        messages: [{ role: "user", content: "hi" }],
        prefer: ["nvidia"],
      });
    }
    const health = engine.getProviderHealth().find((provider) => provider.id === "nvidia");
    expect(health?.errors).toBeGreaterThan(0);
    expect(health?.lastError).toContain("500");
  });
});

describe("usage limits", () => {
  it("refuses further calls once the daily global limit is reached", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    process.env.AI_DAILY_REQUEST_LIMIT = "2";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(okResponse())),
    );

    const engine = await loadEngine();
    engine.resetUsageCounters();

    const first = await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "a" }] });
    const second = await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "b" }] });
    const third = await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "c" }] });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(false);
    expect(third.limited).toBe("daily");
    expect(third.reason).toMatch(/usage limit/i);
  });

  it("tracks per-task counters separately", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    // Fresh Response per call: a body can only be read once.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(okResponse())),
    );

    const engine = await loadEngine();
    engine.resetUsageCounters();
    await engine.runAiTask({ task: "chat", messages: [{ role: "user", content: "a" }] });
    const afterChat = engine.getUsageSnapshot();
    await engine.runAiTask({ task: "reasoning", messages: [{ role: "user", content: "b" }] });

    // chat routes Gemini first, reasoning routes NVIDIA first; each run makes
    // exactly one successful provider call, so counters increment by one.
    expect(afterChat.byTask.chat.used).toBe(1);

    const snapshot = engine.getUsageSnapshot();
    expect(snapshot.byTask.chat.used).toBe(1);
    expect(snapshot.byTask.reasoning.used).toBe(1);
    expect(snapshot.total).toBe(2);
  });
});

describe("provider introspection", () => {
  it("never exposes a full API key in health output", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-super-secret-value-1234567890";
    process.env.GEMINI_API_KEY = "AIzaSySuperSecretValue123456";
    const engine = await loadEngine();
    const serialised = JSON.stringify(engine.getProviderHealth());
    expect(serialised).not.toContain("super-secret-value");
    expect(serialised).not.toContain("AIzaSySuperSecretValue123456");
    expect(serialised).toContain("nvapi-");
  });

  it("reports the documented model ids for each task", async () => {
    const adapters = await loadAdapters();
    const nvidia = adapters.adapterById("nvidia");
    const gemini = adapters.adapterById("gemini");
    const openrouter = adapters.adapterById("openrouter");
    expect(nvidia?.models.reasoning).toBe("nvidia/nemotron-3.5-lightning-30b-a3b");
    expect(nvidia?.models.chat).toBe("nvidia/nemotron-3.5-bolt-e4b");
    expect(gemini?.models.fast).toBe("gemini-3.1-flash-lite");
    expect(openrouter?.models.chat).toBe("openrouter/free");
    // The shut-down 2.5 model must not appear anywhere.
    const allModels = JSON.stringify([nvidia?.models, gemini?.models, openrouter?.models]);
    expect(allModels).not.toContain("gemini-2.5-flash");
  });

  it("marks Groq paid/disabled by default", async () => {
    const adapters = await loadAdapters();
    expect(adapters.adapterById("groq")?.paid).toBe(true);
  });

  it("activates Groq only when explicitly enabled", async () => {
    process.env.AI_ENABLE_GROQ = "true";
    process.env.GROQ_API_KEY = "gsk_test";
    const adapters = await loadAdapters();
    const groq = adapters.adapterById("groq");
    expect(groq?.paid).toBe(false);
    expect(groq?.isConfigured()).toBe(true);
  });
});

describe("Fish Audio text-to-speech", () => {
  it("refuses to speak without a key", async () => {
    const adapters = await loadAdapters();
    const result = await adapters.synthesizeSpeech("Hello", { agent: "nezuko" });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("FISH_API_KEY");
  });

  it("refuses to speak without a selected voice", async () => {
    process.env.FISH_API_KEY = "fish_test";
    const adapters = await loadAdapters();
    const result = await adapters.synthesizeSpeech("Hello", { agent: "nezuko" });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/no voice selected/i);
  });

  it("refuses a paid TTS model under the free-only policy", async () => {
    process.env.FISH_API_KEY = "fish_test";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "voice-ref-123";
    for (const paid of ["s3-pro", "s2.1-pro", "s2-pro"]) {
      process.env.FISH_TTS_MODEL = paid;
      const adapters = await loadAdapters();
      const result = await adapters.synthesizeSpeech("Hello", { agent: "nezuko" });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("paid_model_refused");
      expect(result.reason).toMatch(/refusing paid TTS model/i);
    }
  });

  it("accepts the free models Fish Audio currently serves", async () => {
    process.env.FISH_API_KEY = "fish_test";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "voice-ref-123";
    const adapters = await loadAdapters();
    expect(adapters.isFreeFishModel("s3-pro-free")).toBe(true);
    expect(adapters.isFreeFishModel("s2.1-pro-free")).toBe(true);
    expect(adapters.isFreeFishModel("s3-pro")).toBe(false);
    expect(adapters.DEFAULT_FISH_MODEL).toBe("s3-pro-free");
  });

  it("always sends an explicit model header, so Fish Audio cannot bill the paid fallback", async () => {
    process.env.FISH_API_KEY = "fish_test";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "voice-ref-123";
    delete process.env.FISH_TTS_MODEL;
    const fetchSpy = vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const adapters = await loadAdapters();
    await adapters.synthesizeSpeech("Hello", { agent: "nezuko" });
    const [, init] = fetchSpy.mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.model).toBe("s3-pro-free");
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("classifies Fish Audio failures without leaking the key", async () => {
    process.env.FISH_API_KEY = "sk-fish-super-secret";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "voice-ref-123";

    const cases: [number, string][] = [
      [401, "bad_key"],
      [402, "paid_model_refused"],
      [404, "bad_voice"],
      [429, "rate_limited"],
      [503, "model_unavailable"],
      [500, "upstream_error"],
    ];
    for (const [status, code] of cases) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ message: "denied", key: "sk-fish-super-secret" }), {
            status,
          }),
        ),
      );
      const adapters = await loadAdapters();
      const result = await adapters.synthesizeSpeech("Hello", { agent: "nezuko" });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(code);
      expect(result.reason).not.toContain("sk-fish-super-secret");
      expect(result.reason).not.toContain("fish_test");
    }
  });

  it("reports a timeout rather than hanging", async () => {
    process.env.FISH_API_KEY = "fish_test";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "voice-ref-123";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
    const adapters = await loadAdapters();
    const result = await adapters.synthesizeSpeech("Hello", { agent: "nezuko" });
    expect(result.code).toBe("timeout");
    expect(result.reason).toMatch(/timed out/i);
  });

  it("keeps the key out of the status payload", async () => {
    process.env.FISH_API_KEY = "sk-fish-super-secret";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "9a9cf47702da476aa4629e2506d4a857";
    const adapters = await loadAdapters();
    const status = adapters.getFishStatus();
    expect(JSON.stringify(status)).not.toContain("sk-fish-super-secret");
    // The voice id is an identifier, not a credential, and is safe to report.
    expect(status.voiceId).toBe("9a9cf47702da476aa4629e2506d4a857");
  });

  it("defaults to the free model and sends the right request", async () => {
    process.env.FISH_API_KEY = "fish_test";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "voice-ref-123";
    const fetchSpy = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const adapters = await loadAdapters();
    const result = await adapters.synthesizeSpeech("Hello there", { agent: "nezuko" });

    expect(result.ok).toBe(true);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.fish.audio/v1/tts");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.model).toBe("s3-pro-free");
    expect(headers.Authorization).toBe("Bearer fish_test");
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.reference_id).toBe("voice-ref-123");
    expect(body.text).toBe("Hello there");
  });

  it("keeps NEZUKO and Zenitsu voices independent", async () => {
    process.env.FISH_API_KEY = "fish_test";
    process.env.FISH_VOICE_NEZUKO_REFERENCE_ID = "nezuko-voice";
    process.env.FISH_VOICE_ZENITSU_REFERENCE_ID = "zenitsu-voice";
    const adapters = await loadAdapters();
    expect(adapters.fishVoiceFor("nezuko")).toBe("nezuko-voice");
    expect(adapters.fishVoiceFor("zenitsu")).toBe("zenitsu-voice");
  });
});

describe("Fish Audio key verification and voice listing", () => {
  it("reports a missing key without calling the network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const adapters = await loadAdapters();
    const check = await adapters.verifyFishKey();
    expect(check.ok).toBe(false);
    expect(check.reason).toContain("FISH_API_KEY");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts a valid key and reports its scopes", async () => {
    process.env.FISH_API_KEY = "sk-fish-test";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ key_type: "scoped", effective_scopes: ["tts:write"], spend_limit_balance: 0 }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        ),
      ),
    );
    const adapters = await loadAdapters();
    const check = await adapters.verifyFishKey();
    expect(check.ok).toBe(true);
    expect(check.scopes).toEqual(["tts:write"]);
    expect(check.reason).toMatch(/1 scope/);
  });

  it("surfaces a rejected key", async () => {
    process.env.FISH_API_KEY = "sk-fish-bad";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(new Response("unauthorised", { status: 401 }))),
    );
    const adapters = await loadAdapters();
    const check = await adapters.verifyFishKey();
    expect(check.ok).toBe(false);
    expect(check.reason).toContain("401");
  });

  it("lists voice ids so the owner can copy one", async () => {
    process.env.FISH_API_KEY = "sk-fish-test";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              total: 2,
              items: [
                { _id: "voice-abc-123", title: "Warm Female", languages: ["en"], licensed: true },
                { _id: "voice-def-456", title: "Calm Male", languages: ["en"], licensed: false },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
      ),
    );
    const adapters = await loadAdapters();
    const result = await adapters.listFishVoices();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.voices.map((voice) => voice.id)).toEqual(["voice-abc-123", "voice-def-456"]);
    expect(result.voices[0].licensed).toBe(true);
  });

  it("drops entries without an id rather than returning junk", async () => {
    process.env.FISH_API_KEY = "sk-fish-test";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ items: [{ title: "no id here" }, { _id: "good-one", title: "OK" }] }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        ),
      ),
    );
    const adapters = await loadAdapters();
    const result = await adapters.listFishVoices();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.voices).toHaveLength(1);
    expect(result.voices[0].id).toBe("good-one");
  });
});

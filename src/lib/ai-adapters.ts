import "server-only";

import { SseParser, parseChatDelta } from "@/lib/ai-stream";

/**
 * NEXTVO provider adapters.
 *
 * One adapter per vendor, all normalised to a single `ProviderAdapter` shape, so
 * the router in `ai-engine.ts` never needs to know which vendor it is talking
 * to. Both NEZUKO (storefront) and Zenitsu (admin) use this layer — there is no
 * second provider system.
 *
 * FREE-ONLY POLICY
 * ----------------
 * Every adapter here declares `paid: boolean`. A provider whose `paid` is true
 * is never called, even if a key is present. This is a hard block in the router,
 * not a prompt instruction, so no configuration mistake can produce a charge.
 *
 * Model IDs are taken from the live provider catalogues as of December 2026 and
 * are overridable by environment variable. See docs/ai-gateway-contract.md for
 * the verified list and the dates they were checked.
 */

export type ProviderId = "nvidia" | "openrouter" | "gemini" | "groq";

export type TaskKind = "chat" | "reasoning" | "fast" | "compare" | "voice-script";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AdapterRequest {
  messages: ChatMessage[];
  model: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** Aborts the call (client disconnected, or the caller gave up). */
  signal?: AbortSignal;
  /** When set, the adapter streams and calls this with each text delta. */
  onDelta?: (text: string) => void;
  /** JSON schema name when the caller wants structured output. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
}

export interface AdapterSuccess {
  ok: true;
  /** Text returned by the model. */
  content: string;
  /** Model actually used. For openrouter/free this is the resolved model. */
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  latencyMs: number;
}

export interface AdapterFailure {
  ok: false;
  status: number;
  /** Short, key-free reason. Safe to log and to show in diagnostics. */
  reason: string;
  retryable: boolean;
  /** Set when the failure is a rate limit so the router can back off. */
  retryAfterMs?: number;
  latencyMs: number;
}

export type AdapterResult = AdapterSuccess | AdapterFailure;

export interface ProviderAdapter {
  id: ProviderId;
  label: string;
  /** True when the vendor bills for the configured model. Hard-blocked. */
  paid: boolean;
  baseUrl: string;
  /** Model used for each task when this provider is selected. */
  models: Partial<Record<TaskKind, string>>;
  isConfigured: () => boolean;
  /** Key-free fingerprint for diagnostics. */
  fingerprint: () => string | null;
  /** True when `call` can stream deltas through `onDelta`. */
  streaming: boolean;
  call: (request: AdapterRequest) => Promise<AdapterResult>;
}

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

/** Never returns the whole key — a prefix and length is enough to spot a bad paste. */
function fingerprintOf(key: string): string {
  return `${key.slice(0, 6)}… (${key.length} chars)`;
}

function usageOf(usage: unknown): AdapterSuccess["usage"] {
  if (!usage || typeof usage !== "object") return null;
  const raw = usage as Record<string, unknown>;
  const prompt = Number(raw.prompt_tokens ?? raw.promptTokenCount ?? 0);
  const completion = Number(raw.completion_tokens ?? raw.candidatesTokenCount ?? 0);
  const total = Number(raw.total_tokens ?? raw.totalTokenCount ?? prompt + completion);
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return null;
  return { promptTokens: prompt || 0, completionTokens: completion || 0, totalTokens: total || 0 };
}

function classifyStatus(status: number, retryAfterHeader: string | null): AdapterFailure {
  const retryable = status === 408 || status === 429 || status >= 500;
  let reason: string;
  if (status === 401) reason = "HTTP 401 — key rejected";
  else if (status === 402) reason = "HTTP 402 — payment required (not attempted, free-only policy)";
  else if (status === 403) reason = "HTTP 403 — model not enabled on this account";
  else if (status === 404) reason = "HTTP 404 — model id not found";
  else if (status === 429) reason = "HTTP 429 — rate limited";
  else if (status >= 500) reason = `HTTP ${status} — provider outage`;
  else reason = `HTTP ${status}`;

  const retryAfterSeconds = Number(retryAfterHeader ?? "");
  return {
    ok: false,
    status,
    reason,
    retryable,
    retryAfterMs:
      Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : undefined,
    latencyMs: 0,
  };
}

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_CONTENT_CHARS = 4000;

/**
 * OpenAI-compatible chat completions. NVIDIA, OpenRouter and Groq all speak it,
 * so they share this implementation and differ only in URL, key and headers.
 *
 * With `request.onDelta` the call streams (SSE). The timeout covers the whole
 * reply, and `request.signal` cancels it at once. A provider that ignores
 * `stream: true` and answers with plain JSON still works: the JSON path is kept.
 */
async function openAiCompatibleCall(
  args: {
    baseUrl: string;
    apiKey: string;
    extraHeaders?: Record<string, string>;
    providerLabel: string;
    jsonMode?: boolean;
  },
  request: AdapterRequest,
): Promise<AdapterResult> {
  const started = Date.now();
  const budget = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, budget);
  const onCallerAbort = () => controller.abort();
  if (request.signal?.aborted) controller.abort();
  else request.signal?.addEventListener("abort", onCallerAbort, { once: true });

  const streaming = typeof request.onDelta === "function";

  try {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      temperature: request.temperature ?? 0.4,
      max_tokens: request.maxTokens ?? 400,
      stream: streaming,
    };
    if (args.jsonMode) body.response_format = { type: "json_object" };

    const response = await fetch(`${args.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: streaming ? "text/event-stream" : "application/json",
        Authorization: `Bearer ${args.apiKey}`,
        ...args.extraHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const raw = await response.text().catch(() => "");
      const latencyMs = Date.now() - started;
      const failure = classifyStatus(response.status, response.headers.get("retry-after"));
      console.error(`[ai:${args.providerLabel}] request failed`, response.status, request.model);
      return {
        ...failure,
        latencyMs,
        reason: `${failure.reason}: ${raw.replace(/\s+/g, " ").slice(0, 140)}`,
      };
    }

    const isStream = streaming && (response.headers.get("content-type") ?? "").includes("text/event-stream");
    if (isStream && response.body) {
      const streamed = await readChatStream(response.body, request.onDelta as (t: string) => void);
      const latencyMs = Date.now() - started;
      if (!streamed.content.trim()) {
        return { ok: false, status: response.status, reason: "empty stream", retryable: true, latencyMs };
      }
      return {
        ok: true,
        content: streamed.content.trim().slice(0, MAX_CONTENT_CHARS),
        model: request.model,
        usage: null,
        latencyMs,
      };
    }

    const raw = await response.text().catch(() => "");
    const latencyMs = Date.now() - started;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { ok: false, status: response.status, reason: "non-JSON response", retryable: true, latencyMs };
    }

    const choices = payload.choices as { message?: { content?: unknown } }[] | undefined;
    const content = choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      return { ok: false, status: response.status, reason: "empty message", retryable: true, latencyMs };
    }

    // OpenRouter's free router picks a model per request; record what answered.
    const resolvedModel = typeof payload.model === "string" && payload.model ? payload.model : request.model;

    return {
      ok: true,
      content: content.trim().slice(0, MAX_CONTENT_CHARS),
      model: resolvedModel,
      usage: usageOf(payload.usage),
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - started;
    if (request.signal?.aborted) {
      return { ok: false, status: 0, reason: "cancelled by caller", retryable: false, latencyMs };
    }
    if (timedOut) {
      return { ok: false, status: 0, reason: `timed out after ${budget / 1000}s`, retryable: true, latencyMs };
    }
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      status: 0,
      reason: aborted ? "stream aborted" : "network error",
      retryable: !aborted,
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * Reads an SSE chat stream to completion. Chunks can split anywhere, so the
 * parser buffers until a full event arrives. Stops at [DONE], at finish_reason,
 * or once the reply reaches the size cap.
 */
async function readChatStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (text: string) => void,
): Promise<{ content: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let content = "";
  let finished = false;

  const consume = (events: string[]) => {
    for (const data of events) {
      if (finished) return;
      const delta = parseChatDelta(data);
      if (delta.text) {
        const room = MAX_CONTENT_CHARS - content.length;
        const piece = delta.text.slice(0, Math.max(0, room));
        content += piece;
        if (piece) onDelta(piece);
        if (content.length >= MAX_CONTENT_CHARS) finished = true;
      }
      if (delta.done) finished = true;
    }
  };

  try {
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      consume(parser.push(decoder.decode(value, { stream: true })));
    }
    if (!finished) {
      consume(parser.push(decoder.decode()));
      consume(parser.end());
    }
  } finally {
    // Release the connection when we stop early (cap reached, or a finish).
    if (finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return { content };
}

/* ------------------------------------------------------------------ NVIDIA */

// AI_PROVIDER_MODEL / AI_PROVIDER_BASE_URL are the older, provider-agnostic
// overrides. They still work and take precedence for NVIDIA, so an existing
// deployment that set them does not silently change behaviour.
function nvidiaModels(): Partial<Record<TaskKind, string>> {
  const legacyModel = env("AI_PROVIDER_MODEL");
  // Verified against the build.nvidia.com NIM catalogue on 2026-12-04.
  const reasoning = env("NVIDIA_MODEL_REASONING") || legacyModel || "nvidia/nemotron-3.5-lightning-30b-a3b";
  const chat = env("NVIDIA_MODEL_CHAT") || legacyModel || "nvidia/nemotron-3.5-bolt-e4b";
  return {
    reasoning,
    chat,
    fast: env("NVIDIA_MODEL_FAST") || chat,
    compare: env("NVIDIA_MODEL_REASONING") || reasoning,
    "voice-script": env("NVIDIA_MODEL_CHAT") || chat,
  };
}

function nvidiaBaseUrl(): string {
  return (
    env("AI_PROVIDER_BASE_URL") ||
    env("NVIDIA_BASE_URL") ||
    "https://integrate.api.nvidia.com/v1"
  ).replace(/\/+$/, "");
}

export const nvidiaAdapter: ProviderAdapter = {
  id: "nvidia",
  label: "NVIDIA NIM",
  paid: env("AI_ALLOW_PAID") === "true",
  streaming: true,
  // Getters, not values: a server that reads config lazily must not freeze env
  // at import time, and this keeps the adapter testable.
  get baseUrl() {
    return nvidiaBaseUrl();
  },
  get models() {
    return nvidiaModels();
  },
  isConfigured: () => Boolean(env("NVIDIA_API_KEY")),
  fingerprint: () => (env("NVIDIA_API_KEY") ? fingerprintOf(env("NVIDIA_API_KEY")) : null),
  call: (request) =>
    openAiCompatibleCall(
      { baseUrl: nvidiaBaseUrl(), apiKey: env("NVIDIA_API_KEY"), providerLabel: "nvidia" },
      request,
    ),
};

/* -------------------------------------------------------------- OpenRouter */

export const openRouterAdapter: ProviderAdapter = {
  id: "openrouter",
  label: "OpenRouter (free router)",
  paid: false, // openrouter/free only ever routes to free models.
  streaming: true,
  baseUrl: "https://openrouter.ai/api/v1",
  get models() {
    // The Free Models Router picks a free model per request and reports which
    // one in `model`. It only ever falls back to other free models.
    const model = env("OPENROUTER_MODEL") || "openrouter/free";
    return {
      chat: model,
      reasoning: model,
      fast: model,
      compare: model,
      "voice-script": model,
    };
  },
  isConfigured: () => Boolean(env("OPENROUTER_API_KEY")),
  fingerprint: () => (env("OPENROUTER_API_KEY") ? fingerprintOf(env("OPENROUTER_API_KEY")) : null),
  call: (request) =>
    openAiCompatibleCall(
      {
        baseUrl: openRouterAdapter.baseUrl,
        apiKey: env("OPENROUTER_API_KEY"),
        providerLabel: "openrouter",
        // OpenRouter asks for these to attribute traffic; harmless if ignored.
        extraHeaders: {
          "HTTP-Referer": env("NEXT_PUBLIC_SITE_URL") || "https://nextvo-shop.vercel.app",
          "X-Title": "NEXTVO",
        },
      },
      request,
    ),
};

/* ------------------------------------------------------------------- Groq */

/**
 * Prepared but disabled.
 *
 * Groq's API is OpenAI-compatible and its free tier is real, but the brief says
 * to activate it only once an official endpoint is verified as zero-cost for
 * this account. Until `AI_ENABLE_GROQ=true` is set AND a key exists, the router
 * skips it entirely. `paid` stays true so even a stray config cannot bill.
 */
export const groqAdapter: ProviderAdapter = {
  id: "groq",
  label: "Groq (disabled)",
  paid: env("AI_ENABLE_GROQ") !== "true",
  streaming: true,
  baseUrl: "https://api.groq.com/openai/v1",
  get models() {
    const model = env("GROQ_MODEL") || "llama-3.3-70b-versatile";
    return { chat: model, fast: model };
  },
  isConfigured: () => env("AI_ENABLE_GROQ") === "true" && Boolean(env("GROQ_API_KEY")),
  fingerprint: () => (env("GROQ_API_KEY") ? fingerprintOf(env("GROQ_API_KEY")) : null),
  call: (request) =>
    openAiCompatibleCall(
      { baseUrl: groqAdapter.baseUrl, apiKey: env("GROQ_API_KEY"), providerLabel: "groq" },
      request,
    ),
};

/* ----------------------------------------------------------------- Gemini */

/**
 * Gemini uses `generateContent`, not chat completions, so it gets its own
 * translation rather than a forced abstraction.
 */
async function geminiCall(request: AdapterRequest): Promise<AdapterResult> {
  const started = Date.now();
  const apiKey = env("GEMINI_API_KEY");
  const baseUrl = (env("GEMINI_BASE_URL") || "https://generativelanguage.googleapis.com/v1beta").replace(
    /\/+$/,
    "",
  );

  const systemParts = request.messages.filter((message) => message.role === "system");
  const conversation = request.messages.filter((message) => message.role !== "system");

  const body: Record<string, unknown> = {
    contents: conversation.map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    })),
    generationConfig: {
      temperature: request.temperature ?? 0.4,
      maxOutputTokens: request.maxTokens ?? 400,
      ...(request.jsonSchema ? { responseMimeType: "application/json" } : {}),
    },
  };
  if (systemParts.length) {
    body.systemInstruction = { parts: [{ text: systemParts.map((part) => part.content).join("\n\n") }] };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), request.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const response = await fetch(
      `${baseUrl}/models/${encodeURIComponent(request.model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
    );

    const latencyMs = Date.now() - started;
    const raw = await response.text().catch(() => "");

    if (!response.ok) {
      const failure = classifyStatus(response.status, response.headers.get("retry-after"));
      return {
        ...failure,
        latencyMs,
        reason: `${failure.reason}: ${raw.replace(/\s+/g, " ").slice(0, 140)}`,
      };
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { ok: false, status: response.status, reason: "non-JSON response", retryable: true, latencyMs };
    }

    const candidates = payload.candidates as
      { content?: { parts?: { text?: unknown }[] }; finishReason?: string }[] | undefined;
    const candidate = candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();

    if (!text) {
      // A safety block shows up as a candidate with no parts and finishReason SAFETY.
      const blocked = candidate?.finishReason === "SAFETY";
      return {
        ok: false,
        status: response.status,
        reason: blocked ? "blocked by safety filter" : "empty message",
        retryable: !blocked,
        latencyMs,
      };
    }

    return {
      ok: true,
      content: text.slice(0, 4000),
      model: request.model,
      usage: usageOf(payload.usageMetadata),
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - started;
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      status: 0,
      reason: aborted
        ? `timed out after ${(request.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000}s`
        : "network error",
      retryable: true,
      latencyMs,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export const geminiAdapter: ProviderAdapter = {
  id: "gemini",
  label: "Google Gemini",
  paid: false, // free-tier models only; see models below.
  streaming: false, // Gemini path is non-streaming; engine emits one delta.
  get baseUrl() {
    return (env("GEMINI_BASE_URL") || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  },
  get models() {
    // gemini-3.1-flash-lite: free tier, callable until 2027-05-07.
    // NOTE: gemini-2.5-flash was shut down on 2026-12-01 and is deliberately
    // NOT used. The secondary is 3.5-flash-lite, its successor.
    const fast = env("GEMINI_MODEL_FAST") || "gemini-3.1-flash-lite";
    const chat = env("GEMINI_MODEL_CHAT") || "gemini-3.1-flash-lite";
    const reasoning = env("GEMINI_MODEL_REASONING") || "gemini-3.5-flash-lite";
    return {
      fast,
      chat,
      reasoning,
      compare: reasoning,
      "voice-script": chat,
    };
  },
  isConfigured: () => Boolean(env("GEMINI_API_KEY")),
  fingerprint: () => (env("GEMINI_API_KEY") ? fingerprintOf(env("GEMINI_API_KEY")) : null),
  call: geminiCall,
};

/* ------------------------------------------------------------- Aggregation */

export const ALL_ADAPTERS: ProviderAdapter[] = [nvidiaAdapter, geminiAdapter, openRouterAdapter, groqAdapter];

export function adapterById(id: ProviderId): ProviderAdapter | undefined {
  return ALL_ADAPTERS.find((adapter) => adapter.id === id);
}

/* ------------------------------------------------------------ Fish Audio TTS */

/**
 * Fish Audio text-to-speech.
 *
 * Kept separate from the language-model router on purpose: different vendor,
 * different key, different failure modes.
 *
 * MODEL POLICY
 * ------------
 * Fish Audio's free developer-tier model is `s3-pro-free`, which is what the
 * owner selected for NEXTVO. The paid `s3-pro` / `s2.1-pro` tiers are never
 * selected automatically: the `model` header is always sent explicitly, because
 * Fish Audio's API falls back to the *paid* `s3-pro` when the header is absent or
 * unrecognised. A missing header would therefore silently bill the owner, which
 * is exactly the failure mode this file exists to prevent.
 *
 * `s2.1-pro-free` is still accepted because it is the previous generation's free
 * model and remains in Fish Audio's enum; it is only used when the owner asks for
 * it explicitly.
 *
 * VOICES
 * ------
 * No voice id is invented here. `reference_id` comes from
 * FISH_VOICE_NEZUKO_REFERENCE_ID (or the separate Zenitsu variable). The voice id
 * is an identifier, not a credential, but the API key is never logged, returned,
 * or included in any error message.
 */

/** Free-tier models this integration will speak with. */
export const FREE_FISH_MODELS = ["s3-pro-free", "s2.1-pro-free"] as const;

/** The model used when FISH_TTS_MODEL is unset. */
export const DEFAULT_FISH_MODEL = "s3-pro-free";

export interface FishStatus {
  configured: boolean;
  model: string;
  /** True when the configured model is on the free tier. */
  freeModel: boolean;
  voiceConfigured: boolean;
  /** Voice id for NEZUKO, or "" when unset. Never a secret. */
  voiceId: string;
  keyFingerprint: string | null;
  baseUrl: string;
}

/**
 * Fish Audio base URL. Overridable only so the TTS path can be exercised end to
 * end against a local stub (the sandbox that builds this repo cannot reach
 * api.fish.audio). Production must leave this unset.
 */
export function fishBaseUrl(): string {
  return env("FISH_BASE_URL").replace(/\/+$/, "") || "https://api.fish.audio";
}

export function resolveFishModel(): string {
  const requested = env("FISH_TTS_MODEL").trim();
  return requested || DEFAULT_FISH_MODEL;
}

export function isFreeFishModel(model: string): boolean {
  return (FREE_FISH_MODELS as readonly string[]).includes(model);
}

/** Voice per agent, so NEZUKO and Zenitsu can sound different. */
export function fishVoiceFor(agent: "nezuko" | "zenitsu"): string {
  const raw =
    agent === "zenitsu" ? env("FISH_VOICE_ZENITSU_REFERENCE_ID") : env("FISH_VOICE_NEZUKO_REFERENCE_ID");
  return raw.trim();
}

export function getFishStatus(): FishStatus {
  const key = env("FISH_API_KEY");
  const model = resolveFishModel();
  const voiceId = fishVoiceFor("nezuko");
  return {
    configured: Boolean(key),
    model,
    freeModel: isFreeFishModel(model),
    voiceConfigured: Boolean(voiceId),
    voiceId,
    keyFingerprint: key ? fingerprintOf(key) : null,
    baseUrl: `${fishBaseUrl()}/v1/tts`,
  };
}

export type TtsErrorCode =
  | "ok"
  | "unconfigured"
  | "no_voice"
  | "paid_model_refused"
  | "empty_text"
  | "bad_voice"
  | "bad_key"
  | "model_unavailable"
  | "rate_limited"
  | "upstream_error"
  | "timeout"
  | "network";

export interface TtsResult {
  ok: boolean;
  audio: ArrayBuffer | null;
  contentType: string;
  reason: string;
  /** Machine-readable failure class so the route can pick a status code. */
  code: TtsErrorCode;
  latencyMs: number;
  model: string;
}

const CONTENT_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  opus: "audio/ogg",
};

/** Maps an HTTP status from Fish Audio onto a failure class. */
export function classifyFishStatus(status: number): TtsErrorCode {
  if (status === 401 || status === 403) return "bad_key";
  if (status === 402) return "paid_model_refused";
  if (status === 404) return "bad_voice";
  if (status === 429) return "rate_limited";
  if (status === 503) return "model_unavailable";
  return "upstream_error";
}

/** A customer-facing sentence per failure class. Never contains the key. */
export function describeTtsFailure(code: TtsErrorCode): string {
  switch (code) {
    case "unconfigured":
      return "Voice is not switched on yet.";
    case "no_voice":
      return "No NEZUKO voice has been chosen yet.";
    case "paid_model_refused":
      return "That voice model is not free, so it was not used.";
    case "bad_voice":
      return "The selected NEZUKO voice could not be found.";
    case "bad_key":
      return "The voice service rejected our key.";
    case "model_unavailable":
      return "The free voice model is busy right now.";
    case "rate_limited":
      return "The voice service is receiving too many requests.";
    case "timeout":
      return "The voice service took too long to answer.";
    case "empty_text":
      return "There was nothing to say.";
    case "network":
      return "The voice service could not be reached.";
    default:
      return "Voice is temporarily unavailable.";
  }
}

export async function synthesizeSpeech(
  text: string,
  options: { agent: "nezuko" | "zenitsu"; format?: "mp3" | "wav"; timeoutMs?: number } = {
    agent: "nezuko",
  },
): Promise<TtsResult> {
  const started = Date.now();
  const apiKey = env("FISH_API_KEY");
  const voice = fishVoiceFor(options.agent);
  const model = resolveFishModel();
  const format = options.format ?? "mp3";

  const fail = (code: TtsErrorCode, reason: string, latencyMs = 0): TtsResult => ({
    ok: false,
    audio: null,
    contentType: "",
    reason,
    code,
    latencyMs,
    model,
  });

  if (!apiKey) return fail("unconfigured", "FISH_API_KEY is not configured.");
  if (!voice) {
    return fail(
      "no_voice",
      `No voice selected for ${options.agent}. Set FISH_VOICE_${options.agent.toUpperCase()}_REFERENCE_ID.`,
    );
  }
  // Hard free-only block. Without this a typo'd model name would reach Fish
  // Audio, be rejected, and their API would quietly bill the paid fallback.
  if (!isFreeFishModel(model) && env("AI_ALLOW_PAID") !== "true") {
    return fail(
      "paid_model_refused",
      `Refusing paid TTS model "${model}" under the free-only policy. Use ${DEFAULT_FISH_MODEL}.`,
    );
  }

  const safeText = text.trim().slice(0, 1200);
  if (!safeText) return fail("empty_text", "Nothing to speak.");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);
  try {
    const response = await fetch(`${fishBaseUrl()}/v1/tts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        // Sent explicitly and always: see MODEL POLICY above.
        model,
      },
      body: JSON.stringify({
        text: safeText,
        reference_id: voice,
        format,
        mp3_bitrate: 128,
        chunk_length: 200,
        normalize: true,
        latency: "normal",
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - started;
    if (!response.ok) {
      // The response body can echo the request; scrub anything key-shaped
      // before it can reach a log line or an API response.
      const detail = (await response.text().catch(() => ""))
        .replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]")
        .replace(/Bearer\s+\S+/gi, "[redacted]")
        .replace(/\s+/g, " ")
        .slice(0, 160);
      const code = classifyFishStatus(response.status);
      console.error("[tts:fish]", response.status, code, model);
      return fail(
        code,
        `${describeTtsFailure(code)} (HTTP ${response.status}${detail ? `: ${detail}` : ""})`,
        latencyMs,
      );
    }

    const audio = await response.arrayBuffer();
    if (audio.byteLength === 0) {
      return fail("upstream_error", "Fish Audio returned no audio.", latencyMs);
    }
    return {
      ok: true,
      audio,
      contentType: CONTENT_TYPES[format] ?? "audio/mpeg",
      reason: "ok",
      code: "ok",
      latencyMs,
      model,
    };
  } catch (error) {
    const latencyMs = Date.now() - started;
    const aborted = error instanceof Error && error.name === "AbortError";
    return aborted
      ? fail("timeout", "Fish Audio timed out.", latencyMs)
      : fail("network", "Network error reaching Fish Audio.", latencyMs);
  } finally {
    clearTimeout(timeout);
  }
}

/* ------------------------------------------------- Fish Audio key + voices */

export interface FishKeyCheck {
  ok: boolean;
  reason: string;
  scopes: string[];
  balance: string | null;
}

/**
 * Confirms a key actually works before the owner wires it into a deployment.
 * Uses GET /apikey/self, which per Fish Audio's docs works with any Classic or
 * Scoped key and needs no extra scope.
 */
export async function verifyFishKey(): Promise<FishKeyCheck> {
  const apiKey = env("FISH_API_KEY");
  if (!apiKey) {
    return { ok: false, reason: "FISH_API_KEY is not set in this deployment.", scopes: [], balance: null };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${fishBaseUrl()}/apikey/self`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return {
        ok: false,
        reason: `HTTP ${response.status}: ${detail.replace(/\s+/g, " ").slice(0, 140) || "rejected"}`,
        scopes: [],
        balance: null,
      };
    }
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const scopes = Array.isArray(body.effective_scopes)
      ? body.effective_scopes.filter((scope): scope is string => typeof scope === "string")
      : [];
    const balanceRaw = body.spend_limit_balance ?? body.balance ?? null;
    return {
      ok: true,
      reason: `Key accepted (${scopes.length} scope${scopes.length === 1 ? "" : "s"}).`,
      scopes,
      balance: balanceRaw === null ? null : String(balanceRaw),
    };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      reason: aborted ? "Fish Audio timed out." : "Network error reaching Fish Audio.",
      scopes: [],
      balance: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export interface FishVoice {
  id: string;
  title: string;
  languages: string[];
  licensed: boolean;
}

/**
 * Lists voices available to this key so the owner can copy a reference id
 * instead of hunting through the Voice Library UI. Ids are public model
 * identifiers — they are not secrets — but this is only callable when a key is
 * present.
 */
export async function listFishVoices(
  query?: string,
): Promise<{ ok: true; voices: FishVoice[] } | { ok: false; reason: string }> {
  const apiKey = env("FISH_API_KEY");
  if (!apiKey) return { ok: false, reason: "FISH_API_KEY is not set." };

  const params = new URLSearchParams({ page_size: "20", page_number: "1", sort_by: "score" });
  if (query?.trim()) params.set("title", query.trim());

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${fishBaseUrl()}/model?${params.toString()}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return { ok: false, reason: `HTTP ${response.status}: ${detail.replace(/\s+/g, " ").slice(0, 140)}` };
    }
    const body = (await response.json().catch(() => ({}))) as { items?: unknown };
    const items = Array.isArray(body.items) ? body.items : [];
    const voices: FishVoice[] = items
      .map((raw) => {
        const item = raw as Record<string, unknown>;
        return {
          id: String(item._id ?? ""),
          title: String(item.title ?? "Untitled voice"),
          languages: Array.isArray(item.languages) ? item.languages.map((language) => String(language)) : [],
          licensed: item.licensed === true,
        };
      })
      .filter((voice) => voice.id);

    return { ok: true, voices };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return { ok: false, reason: aborted ? "Fish Audio timed out." : "Network error reaching Fish Audio." };
  } finally {
    clearTimeout(timeout);
  }
}

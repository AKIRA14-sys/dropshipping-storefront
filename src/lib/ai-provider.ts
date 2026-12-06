import "server-only";

/**
 * NEZUKO model access.
 *
 * Any OpenAI-compatible chat completions endpoint works. NVIDIA NIM is the
 * default, and because the base URL, key and model all come from env vars the
 * provider can be changed without touching code.
 *
 * With no key configured the assistant still runs: `runAssistantModel` returns
 * null and the route falls back to catalogue-only answers.
 */

export interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  providerLabel: string;
}

const DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1";
const DEFAULT_NVIDIA_MODEL = "meta/llama-3.3-70b-instruct";
const DEFAULT_NEMOTRON_MODEL = "nvidia/llama-3.1-nemotron-70b-instruct";

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export function getProviderConfig(): ProviderConfig | null {
  // Accept the common spellings so a key pasted as AI_API_KEY / NIM_API_KEY
  // still enables the model instead of silently degrading to local answers.
  const apiKey =
    env("NVIDIA_API_KEY") ||
    env("NIM_API_KEY") ||
    env("AI_PROVIDER_API_KEY") ||
    env("AI_API_KEY") ||
    env("OPENAI_COMPATIBLE_API_KEY");
  if (!apiKey) return null;

  const baseUrl = env("AI_PROVIDER_BASE_URL") || env("NVIDIA_BASE_URL") || DEFAULT_BASE_URL;
  const requestedModel = env("AI_PROVIDER_MODEL") || env("NVIDIA_MODEL");
  const model =
    requestedModel || (apiKey.startsWith("nvapi-") ? DEFAULT_NVIDIA_MODEL : DEFAULT_NEMOTRON_MODEL);

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    apiKey,
    model,
    providerLabel: apiKey.startsWith("nvapi-") ? "nvidia" : "openai-compatible",
  };
}

export function isAssistantModelConfigured(): boolean {
  return getProviderConfig() !== null;
}

export function knownModelOptions(): { id: string; label: string }[] {
  return [
    { id: DEFAULT_NVIDIA_MODEL, label: "Llama 3.3 70B Instruct" },
    { id: DEFAULT_NEMOTRON_MODEL, label: "NVIDIA Nemotron 70B" },
  ];
}

export interface AssistantModelMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ModelCallResult {
  ok: boolean;
  content: string | null;
  /** HTTP status, 0 for a network/abort failure, -1 when no key is configured. */
  status: number;
  /** Short, key-free reason suitable for an error message. */
  reason: string;
  model: string;
  latencyMs: number;
}

function envPresence(): Record<string, boolean> {
  return {
    NVIDIA_API_KEY: Boolean(env("NVIDIA_API_KEY")),
    NIM_API_KEY: Boolean(env("NIM_API_KEY")),
    AI_PROVIDER_API_KEY: Boolean(env("AI_PROVIDER_API_KEY")),
    AI_API_KEY: Boolean(env("AI_API_KEY")),
    OPENAI_COMPATIBLE_API_KEY: Boolean(env("OPENAI_COMPATIBLE_API_KEY")),
  };
}

/**
 * Prefix and length only. Never the key itself — enough to spot a truncated
 * paste, a stray space, or a non-nvapi key without leaking the secret.
 */
function keyFingerprint(apiKey: string): string {
  const prefix = apiKey.slice(0, 6);
  return `${prefix}… (${apiKey.length} chars)`;
}

async function callModel(
  messages: AssistantModelMessage[],
  options: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {},
): Promise<ModelCallResult> {
  const started = Date.now();
  const config = getProviderConfig();
  if (!config) {
    return {
      ok: false,
      content: null,
      status: -1,
      reason: "No model API key is configured for this deployment.",
      model: "",
      latencyMs: 0,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);

  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: options.temperature ?? 0.4,
        top_p: 0.9,
        max_tokens: options.maxTokens ?? 320,
        stream: false,
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - started;
    const raw = await response.text().catch(() => "");

    if (!response.ok) {
      const reason = `HTTP ${response.status}: ${raw.replace(/\s+/g, " ").slice(0, 180) || "no body"}`;
      console.error("NEZUKO model request failed", response.status, config.model, reason);
      return { ok: false, content: null, status: response.status, reason, model: config.model, latencyMs };
    }

    let payload: { choices?: { message?: { content?: unknown } }[] } = {};
    try {
      payload = JSON.parse(raw) as typeof payload;
    } catch {
      return {
        ok: false,
        content: null,
        status: response.status,
        reason: "Model returned a non-JSON response.",
        model: config.model,
        latencyMs,
      };
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      return {
        ok: false,
        content: null,
        status: response.status,
        reason: "Model returned an empty message.",
        model: config.model,
        latencyMs,
      };
    }
    return {
      ok: true,
      content: content.trim().slice(0, 2400),
      status: response.status,
      reason: "ok",
      model: config.model,
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - started;
    const aborted = error instanceof Error && error.name === "AbortError";
    const reason = aborted
      ? "Request timed out after 20s."
      : `Network error: ${error instanceof Error ? error.message : "unknown"}`;
    console.error("NEZUKO model request unavailable", reason);
    return { ok: false, content: null, status: 0, reason, model: config.model, latencyMs };
  } finally {
    clearTimeout(timeout);
  }
}

/** Legacy shape used by the reply builder. */
export async function runAssistantModel(
  messages: AssistantModelMessage[],
  options: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {},
): Promise<string | null> {
  const result = await callModel(messages, options);
  return result.ok ? result.content : null;
}

/**
 * Diagnostic used by /api/assistant/health. Runs a real one-token request so
 * the answer reflects live behaviour, not just whether a variable exists.
 */
export async function probeModel(): Promise<{
  configured: boolean;
  envKeys: Record<string, boolean>;
  keyFingerprint: string | null;
  baseUrl: string | null;
  model: string | null;
  reachable: boolean;
  status: number | null;
  reason: string;
  latencyMs: number;
  sample: string | null;
}> {
  const config = getProviderConfig();
  const envKeys = envPresence();
  if (!config) {
    return {
      configured: false,
      envKeys,
      keyFingerprint: null,
      baseUrl: null,
      model: null,
      reachable: false,
      status: null,
      reason: "NVIDIA_API_KEY is not present in this deployment's environment.",
      latencyMs: 0,
      sample: null,
    };
  }

  const result = await callModel(
    [
      { role: "system", content: "Reply with exactly: pong" },
      { role: "user", content: "ping" },
    ],
    { maxTokens: 12, temperature: 0, timeoutMs: 15_000 },
  );

  return {
    configured: true,
    envKeys,
    keyFingerprint: keyFingerprint(config.apiKey),
    baseUrl: config.baseUrl,
    model: config.model,
    reachable: result.ok,
    status: result.status,
    reason: result.reason,
    latencyMs: result.latencyMs,
    sample: result.content,
  };
}

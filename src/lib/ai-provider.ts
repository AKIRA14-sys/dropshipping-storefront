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

/**
 * Calls the configured model. Returns null on any failure so the caller can
 * degrade to the deterministic catalogue answer instead of erroring.
 */
export async function runAssistantModel(
  messages: AssistantModelMessage[],
  options: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {},
): Promise<string | null> {
  const config = getProviderConfig();
  if (!config) return null;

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

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("NEZUKO model request failed", response.status, config.model, detail.slice(0, 200));
      return null;
    }

    const payload = (await response.json()) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string") return null;
    const trimmed = content.trim();
    return trimmed ? trimmed.slice(0, 2400) : null;
  } catch {
    console.error("NEZUKO model request unavailable");
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

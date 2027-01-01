import "server-only";
import { isAssistantModelConfigured as engineConfigured, runAiTask } from "@/lib/ai-engine";
import { ALL_ADAPTERS, getFishStatus, synthesizeSpeech, type ChatMessage } from "@/lib/ai-adapters";

/**
 * Compatibility surface for the pre-existing NEZUKO code.
 *
 * The real implementation now lives in `ai-engine.ts` (routing, free-only
 * enforcement, fallback, limits) and `ai-adapters.ts` (one adapter per vendor,
 * plus Fish Audio). Everything here delegates so there is exactly one provider
 * system in the codebase — the same one Zenitsu will use.
 */

export type { ChatMessage };
export type AssistantModelMessage = ChatMessage;

export interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  providerLabel: string;
}

/**
 * The first usable free provider, described in the old shape.
 * Kept because diagnostics and the reply builder reference it.
 */
export function getProviderConfig(): ProviderConfig | null {
  const adapter = ALL_ADAPTERS.find((candidate) => !candidate.paid && candidate.isConfigured());
  if (!adapter) return null;
  return {
    baseUrl: adapter.baseUrl,
    apiKey: "", // never materialised outside the adapter
    model: adapter.models.chat ?? "(none)",
    providerLabel: adapter.id,
  };
}

export function isAssistantModelConfigured(): boolean {
  return engineConfigured();
}

export function knownModelOptions(): { id: string; label: string }[] {
  return ALL_ADAPTERS.filter((adapter) => !adapter.paid).map((adapter) => ({
    id: adapter.id,
    label: `${adapter.label}${adapter.isConfigured() ? "" : " (no key)"}`,
  }));
}

export interface ModelCallResult {
  ok: boolean;
  content: string | null;
  status: number;
  reason: string;
  model: string;
  latencyMs: number;
}

/**
 * Legacy helper: returns text or null.
 */
export async function runAssistantModel(
  messages: ChatMessage[],
  options: {
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    requestId?: string;
    surface?: "storefront" | "admin" | "system";
    agent?: "nezuko" | "zenitsu" | "system";
    signal?: AbortSignal;
    onDelta?: (text: string) => void;
  } = {},
): Promise<string | null> {
  const result = await runAiTask({
    task: "chat",
    messages,
    maxTokens: options.maxTokens,
    temperature: options.temperature,
    timeoutMs: options.timeoutMs,
    purpose: "assistant-reply",
    requestId: options.requestId,
    surface: options.surface,
    agent: options.agent,
    signal: options.signal,
    onDelta: options.onDelta,
  });
  return result.ok ? result.content : null;
}

/** Detailed variant, used by the diagnostics endpoint. */
export async function callAssistantModel(
  messages: ChatMessage[],
  options: {
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    requestId?: string;
  } = {},
): Promise<ModelCallResult> {
  const result = await runAiTask({
    task: "chat",
    messages,
    maxTokens: options.maxTokens,
    temperature: options.temperature,
    timeoutMs: options.timeoutMs,
    purpose: "assistant-reply",
    requestId: options.requestId,
  });
  return {
    ok: result.ok,
    content: result.content,
    status: result.ok ? 200 : 503,
    reason: result.ok ? "ok" : result.reason,
    model: result.model ?? "",
    latencyMs: result.latencyMs,
  };
}

/**
 * Health probe. Runs a real task through the router so the answer reflects live
 * behaviour rather than the presence of an environment variable.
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
  const envKeys = {
    NVIDIA_API_KEY: Boolean(process.env.NVIDIA_API_KEY?.trim()),
    OPENROUTER_API_KEY: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    GEMINI_API_KEY: Boolean(process.env.GEMINI_API_KEY?.trim()),
    GROQ_API_KEY: Boolean(process.env.GROQ_API_KEY?.trim()),
  };

  const free = ALL_ADAPTERS.filter((adapter) => !adapter.paid);
  const usable = free.find((adapter) => adapter.isConfigured());

  if (!usable) {
    return {
      configured: false,
      envKeys,
      keyFingerprint: null,
      baseUrl: null,
      model: null,
      reachable: false,
      status: null,
      reason: "No free AI provider key is present in this deployment.",
      latencyMs: 0,
      sample: null,
    };
  }

  const result = await runAiTask({
    task: "fast",
    messages: [
      { role: "system", content: "Reply with exactly: pong" },
      { role: "user", content: "ping" },
    ],
    maxTokens: 12,
    temperature: 0,
    timeoutMs: 15_000,
    purpose: "health-probe",
    surface: "system",
    agent: "system",
  });

  return {
    configured: true,
    envKeys,
    keyFingerprint: usable.fingerprint(),
    baseUrl: usable.baseUrl,
    model: result.model ?? usable.models.fast ?? null,
    reachable: result.ok,
    status: result.ok ? 200 : 503,
    reason: result.ok ? "ok" : result.reason,
    latencyMs: result.latencyMs,
    sample: result.content,
  };
}

/** Fish Audio wiring, surfaced for diagnostics. */
export function getTtsStatus() {
  return getFishStatus();
}

export { synthesizeSpeech };

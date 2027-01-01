/**
 * Vision-model routing for camera search.
 *
 * Order: NVIDIA_MODEL_VISION first, then any models in NVIDIA_MODEL_VISION_FALLBACKS.
 * Only the first healthy model is called; the next is tried only after a failure, or when
 * the caller reports uncertainty. Models that are not on the image-capable allowlist are
 * never called. There is no paid-provider path: the chain uses the NVIDIA endpoint only.
 *
 * Secrets: the API key is read from the environment, sent only as a request header, and never
 * placed in diagnostics, logs, or responses.
 */

export const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
export const VISION_TIMEOUT_MS = 20_000;
const MIN_ATTEMPT_MS = 1_000;

/** Image-capable models this code knows how to call. Anything else is refused. */
const IMAGE_CAPABLE_MODELS: Record<string, { family: string }> = {
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning": { family: "nemotron-omni" },
  "meta/llama-3.2-11b-vision-instruct": { family: "llama-3.2-vision" },
  "meta/llama-3.2-90b-vision-instruct": { family: "llama-3.2-vision" },
  "qwen/qwen2.5-vl-72b-instruct": { family: "qwen2.5-vl" },
};

export function supportsImageInput(modelId: string): boolean {
  return Object.prototype.hasOwnProperty.call(IMAGE_CAPABLE_MODELS, modelId);
}

export interface VisionModelDiagnostic {
  id: string;
  provider: "nvidia";
  imageSupport: boolean;
  configured: boolean;
  endpointAvailable: boolean | null;
  lastLatencyMs: number | null;
  lastFailure: string | null;
}

export interface VisionChainEntry {
  id: string;
  imageSupport: boolean;
}

/** Ordered list of vision models from env. Blank and duplicate entries are removed. */
export function visionModelChain(env: Record<string, string | undefined> = process.env): VisionChainEntry[] {
  const primary = (env.NVIDIA_MODEL_VISION ?? "").trim();
  const fallbacks = (env.NVIDIA_MODEL_VISION_FALLBACKS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const ids = Array.from(new Set([primary, ...fallbacks].filter(Boolean)));
  return ids.map((id) => ({ id, imageSupport: supportsImageInput(id) }));
}

export type VisionCallOutcome =
  | { ok: true; modelId: string; latencyMs: number; text: string }
  | { ok: false; modelId: string; latencyMs: number; reason: VisionFailureReason };

export type VisionFailureReason =
  | "not-configured"
  | "image-unsupported"
  | "timeout"
  | "rate-limited"
  | "http-error"
  | "network-error"
  | "empty-answer";

/**
 * Call one vision model. Returns a sanitised outcome; never throws and never returns the
 * raw provider body, which can echo request content.
 */
export async function callVisionModel(
  modelId: string,
  body: Record<string, unknown>,
  options: { apiKey: string; url?: string; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<VisionCallOutcome> {
  const started = Date.now();
  const fail = (reason: VisionFailureReason): VisionCallOutcome => ({
    ok: false,
    modelId,
    latencyMs: Date.now() - started,
    reason,
  });
  if (!options.apiKey) return fail("not-configured");
  if (!supportsImageInput(modelId)) return fail("image-unsupported");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? VISION_TIMEOUT_MS);
  try {
    const response = await (options.fetchImpl ?? fetch)(options.url ?? NVIDIA_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ ...body, model: modelId }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (response.status === 429) return fail("rate-limited");
    if (!response.ok) return fail("http-error");
    const json = (await response.json().catch(() => null)) as {
      choices?: { message?: { content?: unknown } }[];
    } | null;
    const content = json?.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content.trim() : "";
    if (!text) return fail("empty-answer");
    return { ok: true, modelId, latencyMs: Date.now() - started, text };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return fail(aborted ? "timeout" : "network-error");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Try models in order. Stops at the first success that the caller accepts. Escalates on
 * failure, or when `accept` returns false (uncertain or invalid answer).
 */
export async function runVisionChain(
  chain: VisionChainEntry[],
  buildBody: (modelId: string) => Record<string, unknown>,
  options: {
    apiKey: string;
    accept: (text: string) => boolean;
    timeoutMs?: number;
    /** Absolute epoch ms. No attempt starts after it, and each attempt is capped to what remains. */
    deadline?: number;
    fetchImpl?: typeof fetch;
    url?: string;
  },
): Promise<{ outcome: VisionCallOutcome | null; attempts: VisionCallOutcome[] }> {
  const attempts: VisionCallOutcome[] = [];
  for (const entry of chain) {
    if (!entry.imageSupport) {
      attempts.push({ ok: false, modelId: entry.id, latencyMs: 0, reason: "image-unsupported" });
      continue;
    }
    const remaining = options.deadline === undefined ? Infinity : options.deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) {
      attempts.push({ ok: false, modelId: entry.id, latencyMs: 0, reason: "timeout" });
      break;
    }
    const timeoutMs = Math.min(options.timeoutMs ?? VISION_TIMEOUT_MS, remaining);
    const outcome = await callVisionModel(entry.id, buildBody(entry.id), { ...options, timeoutMs });
    attempts.push(outcome);
    if (outcome.ok && options.accept(outcome.text)) return { outcome, attempts };
  }
  return { outcome: null, attempts };
}

/** Sanitised diagnostics for every configured vision model. Never includes keys. */
export function visionDiagnostics(
  env: Record<string, string | undefined> = process.env,
): VisionModelDiagnostic[] {
  const hasKey = Boolean((env.NVIDIA_API_KEY ?? "").trim());
  return visionModelChain(env).map((entry) => ({
    id: entry.id,
    provider: "nvidia",
    imageSupport: entry.imageSupport,
    configured: hasKey,
    endpointAvailable: null,
    lastLatencyMs: null,
    lastFailure: null,
  }));
}

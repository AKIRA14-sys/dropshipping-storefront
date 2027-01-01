/**
 * Client for the self-hosted SigLIP 2 embedding service (google/siglip2-base-patch16-224).
 *
 * Configuration comes only from environment variables, never from the browser:
 *   SIGLIP_SERVICE_URL  https base URL of the service (http://localhost allowed for tests)
 *   SIGLIP_API_KEY      bearer key set on the service
 *
 * If either is missing, or the URL is not https, embeddings are disabled and callers fall back
 * to the vision-model shortlist. Errors returned to callers carry a short reason code only;
 * they never include the key, the URL, or the service's response body.
 */

export const SIGLIP_MODEL_ID = "google/siglip2-base-patch16-224";
export const SIGLIP_DIMENSIONS = 768;
export const SIGLIP_DISTANCE_OP = "cosine" as const;
export const SIGLIP_TIMEOUT_MS = 8_000;
export const SIGLIP_MAX_BATCH = 16;

export interface SiglipConfig {
  baseUrl: string;
  apiKey: string;
}

export type SiglipFailure =
  "not-configured" | "timeout" | "unauthorised" | "rejected" | "unavailable" | "bad-response";

export type SiglipResult = { ok: true; vectors: number[][] } | { ok: false; reason: SiglipFailure };

export function siglipConfigFromEnv(
  env: Partial<Record<string, string | undefined>> = process.env,
): SiglipConfig | null {
  const baseUrl = env.SIGLIP_SERVICE_URL?.trim() ?? "";
  const apiKey = env.SIGLIP_API_KEY?.trim() ?? "";
  if (!baseUrl || !apiKey) return null;
  try {
    const url = new URL(baseUrl);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    if (url.username || url.password) return null;
    return { baseUrl: url.origin + url.pathname.replace(/\/+$/, ""), apiKey };
  } catch {
    return null;
  }
}

/** A vector is usable only if it has the expected length and finite numbers only. */
export function isValidVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === SIGLIP_DIMENSIONS &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

/**
 * Accepts the response shapes a small embedding service commonly uses:
 * {"embeddings": [[...]]}, {"data": [{"embedding": [...]}]} or a bare [[...]].
 * Anything else is a bad response; nothing is guessed.
 */
export function parseVectors(body: unknown): number[][] | null {
  let candidates: unknown = null;
  if (Array.isArray(body)) candidates = body;
  else if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.embeddings)) candidates = record.embeddings;
    else if (Array.isArray(record.data)) {
      candidates = record.data.map((item) =>
        item && typeof item === "object" ? (item as Record<string, unknown>).embedding : undefined,
      );
    }
  }
  if (!Array.isArray(candidates)) return null;
  return candidates.every(isValidVector) ? (candidates as number[][]) : null;
}

export interface SiglipClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function statusReason(status: number): SiglipFailure {
  if (status === 401) return "unauthorised";
  if (status === 413 || status === 415 || status === 422) return "rejected";
  return "unavailable";
}

async function call(
  config: SiglipConfig,
  path: string,
  init: { method: "GET" | "POST"; body?: BodyInit; json?: boolean },
  options: SiglipClientOptions,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: SiglipFailure }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}` };
    if (init.json) headers["Content-Type"] = "application/json";
    const response = await fetchImpl(`${config.baseUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body,
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? SIGLIP_TIMEOUT_MS),
    });
    if (!response.ok) return { ok: false, reason: statusReason(response.status) };
    return { ok: true, body: await response.json() };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return {
      ok: false,
      reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable",
    };
  }
}

/** Embed customer or catalogue images. Batches are capped at SIGLIP_MAX_BATCH per request. */
export async function embedImages(
  config: SiglipConfig,
  images: { bytes: Uint8Array; type: "jpeg" | "png" | "webp" }[],
  options: SiglipClientOptions = {},
): Promise<SiglipResult> {
  if (images.length === 0) return { ok: true, vectors: [] };
  if (images.length > SIGLIP_MAX_BATCH) return { ok: false, reason: "rejected" };
  const form = new FormData();
  for (const image of images) {
    const mime = image.type === "jpeg" ? "image/jpeg" : image.type === "png" ? "image/png" : "image/webp";
    form.append("file", new Blob([image.bytes as BlobPart], { type: mime }), "image");
  }
  const result = await call(config, "/embed/image", { method: "POST", body: form }, options);
  if (!result.ok) return result;
  const vectors = parseVectors(result.body);
  if (!vectors || vectors.length !== images.length) return { ok: false, reason: "bad-response" };
  return { ok: true, vectors };
}

/** Embed a short text query with the same model (for text-to-image search later). */
export async function embedText(
  config: SiglipConfig,
  text: string,
  options: SiglipClientOptions = {},
): Promise<SiglipResult> {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 200) return { ok: false, reason: "rejected" };
  const result = await call(
    config,
    "/v1/embeddings",
    { method: "POST", body: JSON.stringify({ input: trimmed }), json: true },
    options,
  );
  if (!result.ok) return result;
  const vectors = parseVectors(result.body);
  if (!vectors || vectors.length !== 1) return { ok: false, reason: "bad-response" };
  return { ok: true, vectors };
}

/** Health probe for diagnostics. Never returns the key or the body. */
export async function siglipHealth(
  config: SiglipConfig,
  options: SiglipClientOptions = {},
): Promise<{ ok: true } | { ok: false; reason: SiglipFailure }> {
  const result = await call(config, "/health", { method: "GET" }, options);
  return result.ok ? { ok: true } : result;
}

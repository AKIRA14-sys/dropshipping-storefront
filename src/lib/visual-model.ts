/**
 * Pure helpers for the vision-model step: request construction, candidate selection,
 * and strict validation of the model's answer. No network access here.
 */

import type { Product } from "@/types/product";

export interface VisionImageInput {
  /** Human-readable label placed in the text part, e.g. "Candidate 2". */
  label: string;
  /** data:image/...;base64,... URI built by the server from validated bytes. */
  dataUri: string;
}

export interface VisionRequestOptions {
  model: string;
  instruction: string;
  images: VisionImageInput[];
  /** Optional text placed after the images, e.g. a numbered product list. */
  extraText?: string;
  maxTokens: number;
  /** Nemotron Omni reasons by default; the visual task does not need it. */
  disableThinking: boolean;
}

/**
 * OpenAI-compatible chat payload with image content parts. The image comes first so the
 * model reads the customer's photo before the candidate list.
 */
export function buildVisionRequest(options: VisionRequestOptions) {
  const content: Record<string, unknown>[] = [];
  for (const image of options.images) {
    content.push({ type: "text", text: `${image.label}:` });
    content.push({ type: "image_url", image_url: { url: image.dataUri } });
  }
  if (options.extraText) content.push({ type: "text", text: options.extraText });
  content.push({ type: "text", text: options.instruction });
  const body: Record<string, unknown> = {
    model: options.model,
    messages: [{ role: "user", content }],
    max_tokens: options.maxTokens,
    temperature: 0.1,
    stream: false,
  };
  if (options.disableThinking) body.chat_template_kwargs = { enable_thinking: false };
  return body;
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "a",
  "an",
  "of",
  "in",
  "on",
  "to",
  "or",
  "is",
  "it",
  "this",
  "that",
  "item",
  "product",
  "photo",
  "image",
  "picture",
  "black",
  "white",
]);

export function keywordsFrom(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
  return Array.from(new Set(words)).slice(0, 24);
}

function searchableText(product: Product): string {
  return [
    product.name,
    product.brand,
    product.category_name,
    product.subcategory_name,
    ...(product.search_terms ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * Pick the catalogue products whose names and categories share the most words with the
 * model's description of the photo. Products with no overlap are never candidates.
 */
export function selectCandidates(keywords: string[], products: Product[], limit = 6): Product[] {
  if (keywords.length === 0) return [];
  return products
    .map((product) => {
      const haystack = searchableText(product);
      const score = keywords.reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0);
      return { product, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
    .slice(0, limit)
    .map((entry) => entry.product);
}

export interface VerifiedMatch {
  productId: string;
  confidence: number;
  reason: string;
}

export type VerificationResult =
  { ok: true; matches: VerifiedMatch[]; noConfidentMatch: boolean } | { ok: false; reason: string };

/** Pull the first JSON object out of a model answer, tolerating code fences. */
export function extractJsonObject(text: string): unknown | null {
  const stripped = text.replace(/```(?:json)?/gi, "").trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return null;
  }
}

const MIN_CONFIDENCE = 0.6;

/**
 * Validate the model's verdict against the candidate list it was given. Any product ID
 * not in the list is dropped. Confidence is clamped and must be a finite number.
 */
export function validateVerification(raw: unknown, candidateIds: string[]): VerificationResult {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "The model answer was not structured." };
  const record = raw as { matches?: unknown; no_confident_match?: unknown };
  const allowed = new Set(candidateIds);
  const matches: VerifiedMatch[] = [];
  if (Array.isArray(record.matches)) {
    for (const entry of record.matches) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as { product_id?: unknown; confidence?: unknown; reason?: unknown };
      if (typeof item.product_id !== "string" || !allowed.has(item.product_id)) continue;
      const confidence =
        typeof item.confidence === "number" && Number.isFinite(item.confidence)
          ? Math.min(1, Math.max(0, item.confidence))
          : 0;
      if (confidence < MIN_CONFIDENCE) continue;
      matches.push({
        productId: item.product_id,
        confidence,
        reason: typeof item.reason === "string" ? item.reason.slice(0, 200) : "",
      });
    }
  }
  matches.sort((a, b) => b.confidence - a.confidence);
  return { ok: true, matches, noConfidentMatch: matches.length === 0 };
}

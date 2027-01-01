/**
 * Server pipeline for camera photo search: shortlist catalogue candidates with the vision
 * model (batched, capped), verify them against the customer's photo, and return real product
 * records.
 *
 * Every product returned comes from the catalogue data passed in, never from model output.
 * The model only chooses among candidate labels (C1..C3); IDs and prices are resolved here.
 */

import { productDisplayPrice } from "@/lib/catalog-helpers";
import { checkUpload, UPLOAD_MIME, type UploadImageType } from "@/lib/visual-upload";
import { buildVisionRequest, extractJsonObject, validateVerification } from "@/lib/visual-model";
import { SIGLIP_MODEL_ID } from "@/lib/siglip-client";
import { runVisionChain, type VisionChainEntry } from "@/lib/visual-vision";
import type { Product } from "@/types/product";

/** Products offered to the verifier, and the gallery images sent per product and in total. */
export const MAX_CANDIDATE_PRODUCTS = 3;
export const MAX_IMAGES_PER_CANDIDATE = 2;
export const MAX_CANDIDATE_IMAGES = 6;
export const MAX_CANDIDATE_IMAGE_BYTES = 3 * 1024 * 1024;
const CANDIDATE_LABELS = ["C1", "C2", "C3", "C4", "C5", "C6"] as const;

export interface VisualSearchDeps {
  apiKey: string;
  chain: VisionChainEntry[];
  /** Products eligible for recognition. Must come from the active catalogue query. */
  products: Product[];
  /**
   * Optional embedding shortlist (SigLIP 2 over pgvector). Returns eligible products ordered by
   * similarity, or null/empty to fall back to the vision-model shortlist. Its output is still
   * verified by the vision model before anything is shown.
   */
  embeddingShortlist?: (bytes: Uint8Array, type: UploadImageType) => Promise<Product[] | null>;
  /** Fetch one candidate image. Must return null for anything outside the allowed storage host. */
  fetchCandidateImage: (url: string) => Promise<{ bytes: Uint8Array; type: UploadImageType } | null>;
  fetchImpl?: typeof fetch;
  visionTimeoutMs?: number;
}

export interface VisualMatchCard {
  id: string;
  slug: string;
  name: string;
  priceNgn: number;
  imageUrl: string | null;
  /** False when variants are unverified: recognised but not purchasable. */
  purchasable: boolean;
  reason: string;
  confidence: number;
}

export type VisualSearchResult =
  | { status: "matched"; matches: VisualMatchCard[]; modelUsed: string; message: string }
  | { status: "no-match"; matches: []; modelUsed: string | null; message: string }
  | { status: "invalid"; matches: []; modelUsed: null; message: string }
  | { status: "unavailable"; matches: []; modelUsed: null; message: string; fallback: "dhash" };

export const NO_MATCH_MESSAGE = "No close product match found. Try another picture or browse the store.";
export const UNAVAILABLE_MESSAGE =
  "Smart photo search is unavailable right now. Showing a quick visual match instead.";

export function cardImageOf(product: Product): string | null {
  return (
    product.card_image_url ||
    product.image_url ||
    product.images?.[0]?.card_image_url ||
    product.images?.[0]?.image_url ||
    null
  );
}

/** Every gallery image of an eligible product, deduplicated, primary image first. */
export function galleryImagesOf(product: Product): string[] {
  const urls = [
    product.card_image_url,
    product.image_url,
    ...(product.images ?? []).flatMap((image) => [image.card_image_url, image.image_url]),
  ].filter((url): url is string => typeof url === "string" && url.length > 0);
  return Array.from(new Set(urls));
}

function toDataUri(bytes: Uint8Array, type: UploadImageType): string {
  return `data:${UPLOAD_MIME[type]};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** Shortlist batches read the catalogue in turn; each batch is one vision call. */
export const SHORTLIST_BATCH_SIZE = 120;
export const MAX_SHORTLIST_PRODUCTS = 1000;
/** Shortlist batches read in parallel groups of this size, in catalogue order. */
export const SHORTLIST_CONCURRENCY = 3;
/** Time budgets (ms). Worst case: shortlist (30s) + parallel image fetch (3s) + verify (16s) + catalogue load stays under the route's 60s limit. */
export const SHORTLIST_BUDGET_MS = 30_000;
export const VERIFY_BUDGET_MS = 16_000;
const MAX_NAME_CHARS = 90;

const SHORTLIST_INSTRUCTION =
  'The first image is the customer photo. The numbered lines above are store products (name | brand | category). Which labels show the same kind of product as the photo? Reply with JSON only: {"candidates":["P3"]}. Use at most 3 labels, copied exactly from the list. If none fit, reply {"candidates":[]}.';

const VERIFY_INSTRUCTION =
  'The first image is the customer photo. The labelled images are candidate products from the store; two labels may show the same product from different angles. Reply with JSON only: {"matches":[{"product_id":"C1","confidence":0.0,"reason":"short reason"}]}. Include only candidates that are clearly the same product; use confidence from 0 to 1. If none match, reply {"matches":[]}.';

/** One catalogue line for the shortlist prompt. Control characters and long names are trimmed. */
export function productListLine(product: Product, label: string): string {
  const clean = (value: string) =>
    value
      .split("")
      .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
      .join("")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_NAME_CHARS);
  const parts = [product.name, product.brand, product.category_name]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map(clean);
  return `${label}: ${parts.join(" | ")}`;
}

export function shortlistBatches(products: Product[]): Product[][] {
  const capped = products.slice(0, MAX_SHORTLIST_PRODUCTS);
  const batches: Product[][] = [];
  for (let i = 0; i < capped.length; i += SHORTLIST_BATCH_SIZE) {
    batches.push(capped.slice(i, i + SHORTLIST_BATCH_SIZE));
  }
  return batches;
}

export async function runVisualSearch(
  bytes: Uint8Array,
  deps: VisualSearchDeps,
): Promise<VisualSearchResult> {
  const upload = checkUpload(bytes);
  if (!upload.ok) return { status: "invalid", matches: [], modelUsed: null, message: upload.reason };
  const photoUri = toDataUri(bytes, upload.type);
  const baseOptions = { apiKey: deps.apiKey, timeoutMs: deps.visionTimeoutMs, fetchImpl: deps.fetchImpl };

  // Step 1: shortlist. The model reads the eligible catalogue in batches, a few at a time, in
  // catalogue order, so a product whose name shares no words with the photo can still be found.
  // Every label it returns must exist in the batch it was shown. A failed batch does not discard
  // candidates already found; only a run where no batch could be read is reported as unavailable.
  const candidates: Product[] = [];
  let modelUsed: string | null = null;
  let batchesRead = 0;
  const shortlistDeadline = Date.now() + SHORTLIST_BUDGET_MS;
  const batches = shortlistBatches(deps.products);

  // Embedding shortlist first, when configured. An empty or failed result falls through to vision.
  const embedded = deps.embeddingShortlist
    ? await deps.embeddingShortlist(bytes, upload.type).catch(() => null)
    : null;
  const embeddingHit = Array.isArray(embedded) && embedded.length > 0;
  if (embedded && embeddingHit) {
    for (const product of embedded) {
      if (candidates.length >= MAX_CANDIDATE_PRODUCTS) break;
      if (!candidates.some((existing) => existing.id === product.id)) candidates.push(product);
    }
    modelUsed = SIGLIP_MODEL_ID;
  }

  async function readBatch(batch: Product[]): Promise<{ modelId: string; picked: Product[] } | null> {
    const byLabel = new Map(batch.map((product, index) => [`P${index + 1}`, product]));
    const listing = [...byLabel.entries()]
      .map(([label, product]) => productListLine(product, label))
      .join("\n");
    const result = await runVisionChain(
      deps.chain,
      (modelId) =>
        buildVisionRequest({
          model: modelId,
          instruction: SHORTLIST_INSTRUCTION,
          images: [{ label: "Customer photo", dataUri: photoUri }],
          extraText: `Store products:\n${listing}`,
          maxTokens: 256,
          disableThinking: true,
        }),
      {
        ...baseOptions,
        deadline: shortlistDeadline,
        accept: (text) => {
          const json = extractJsonObject(text) as { candidates?: unknown } | null;
          return Array.isArray(json?.candidates);
        },
      },
    );
    if (!result.outcome || !result.outcome.ok) return null;
    const json = extractJsonObject(result.outcome.text) as { candidates: unknown[] };
    const picked: Product[] = [];
    for (const raw of json.candidates) {
      if (typeof raw !== "string") continue;
      const product = byLabel.get(raw.trim());
      if (product && !picked.some((existing) => existing.id === product.id)) picked.push(product);
    }
    return { modelId: result.outcome.modelId, picked };
  }

  for (
    let start = 0;
    !embeddingHit && start < batches.length && candidates.length < MAX_CANDIDATE_PRODUCTS;
    start += SHORTLIST_CONCURRENCY
  ) {
    const group = await Promise.all(batches.slice(start, start + SHORTLIST_CONCURRENCY).map(readBatch));
    for (const read of group) {
      if (!read) continue;
      batchesRead += 1;
      modelUsed = read.modelId;
      for (const product of read.picked) {
        if (candidates.some((existing) => existing.id === product.id)) continue;
        candidates.push(product);
        if (candidates.length >= MAX_CANDIDATE_PRODUCTS) break;
      }
    }
  }
  if (!embeddingHit && batchesRead === 0) return unavailable();
  if (candidates.length === 0) return noMatch(modelUsed);

  // Step 3: fetch candidate gallery images (allowed storage host only), in parallel.
  // Each product contributes up to two gallery images so a product seen from two angles is not
  // judged from one photo. Labels map back to the product.
  const wanted: { product: Product; url: string }[] = [];
  for (const product of candidates) {
    for (const url of galleryImagesOf(product).slice(0, MAX_IMAGES_PER_CANDIDATE)) {
      if (wanted.length < MAX_CANDIDATE_IMAGES) wanted.push({ product, url });
    }
  }
  const fetched = await Promise.all(wanted.map(({ url }) => deps.fetchCandidateImage(url)));
  const labelled: { label: string; product: Product; image: { bytes: Uint8Array; type: UploadImageType } }[] =
    [];
  fetched.forEach((image, index) => {
    if (!image) return;
    labelled.push({ label: CANDIDATE_LABELS[labelled.length], product: wanted[index].product, image });
  });
  if (labelled.length === 0) return noMatch(modelUsed);

  // Step 4: verify with the photo plus labelled candidates in one multi-image request.
  const verify = await runVisionChain(
    deps.chain,
    (modelId) =>
      buildVisionRequest({
        model: modelId,
        instruction: VERIFY_INSTRUCTION,
        images: [
          { label: "Customer photo", dataUri: photoUri },
          ...labelled.map((entry) => ({
            label: entry.label,
            dataUri: toDataUri(entry.image.bytes, entry.image.type),
          })),
        ],
        maxTokens: 512,
        disableThinking: true,
      }),
    {
      ...baseOptions,
      deadline: Date.now() + VERIFY_BUDGET_MS,
      accept: (text) => extractJsonObject(text) !== null,
    },
  );
  if (!verify.outcome || !verify.outcome.ok) return unavailable();

  const verdict = validateVerification(
    extractJsonObject(verify.outcome.text),
    labelled.map((entry) => entry.label),
  );
  if (!verdict.ok || verdict.noConfidentMatch) return noMatch(verify.outcome.modelId);

  const byLabel = new Map(labelled.map((entry) => [entry.label, entry.product]));
  const matches: VisualMatchCard[] = [];
  const seenProducts = new Set<string>();
  for (const match of verdict.matches) {
    const product = byLabel.get(match.productId);
    // Several labels can show one product; report it once, at its best confidence.
    if (!product || seenProducts.has(product.id)) continue;
    seenProducts.add(product.id);
    matches.push({
      id: product.id,
      slug: product.slug,
      name: product.name,
      priceNgn: productDisplayPrice(product),
      imageUrl: cardImageOf(product),
      purchasable: !product.variantsUnverified,
      reason: match.reason,
      confidence: match.confidence,
    });
  }
  if (matches.length === 0) return noMatch(verify.outcome.modelId);
  return { status: "matched", matches, modelUsed: verify.outcome.modelId, message: "" };

  function noMatch(modelUsed: string | null): VisualSearchResult {
    return { status: "no-match", matches: [], modelUsed, message: NO_MATCH_MESSAGE };
  }
  function unavailable(): VisualSearchResult {
    return {
      status: "unavailable",
      matches: [],
      modelUsed: null,
      message: UNAVAILABLE_MESSAGE,
      fallback: "dhash",
    };
  }
}

/** True when a fetched candidate URL is on the Supabase public storage path. */
export function isAllowedCandidateUrl(url: string, supabaseUrl: string): boolean {
  try {
    const target = new URL(url);
    const base = new URL(supabaseUrl);
    return (
      target.protocol === "https:" &&
      target.hostname === base.hostname &&
      target.pathname.startsWith("/storage/v1/object/public/")
    );
  } catch {
    return false;
  }
}

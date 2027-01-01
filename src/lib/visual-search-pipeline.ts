/**
 * Server pipeline for camera photo search: describe the photo, select catalogue candidates,
 * verify candidates against the photo, and return real product records.
 *
 * Every product returned comes from the catalogue data passed in, never from model output.
 * The model only chooses among candidate labels (C1..C3); IDs and prices are resolved here.
 */

import { productDisplayPrice } from "@/lib/catalog-helpers";
import { checkUpload, UPLOAD_MIME, type UploadImageType } from "@/lib/visual-upload";
import {
  buildVisionRequest,
  extractJsonObject,
  keywordsFrom,
  selectCandidates,
  validateVerification,
} from "@/lib/visual-model";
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

const DESCRIBE_INSTRUCTION =
  'Look at the customer photo of a product. Reply with JSON only: {"keywords":["..."]} listing up to 12 lowercase words naming the product type, colour, material and brand if visible.';

const VERIFY_INSTRUCTION =
  'The first image is the customer photo. The labelled images are candidate products from the store; two labels may show the same product from different angles. Reply with JSON only: {"matches":[{"product_id":"C1","confidence":0.0,"reason":"short reason"}]}. Include only candidates that are clearly the same product; use confidence from 0 to 1. If none match, reply {"matches":[]}.';

export async function runVisualSearch(
  bytes: Uint8Array,
  deps: VisualSearchDeps,
): Promise<VisualSearchResult> {
  const upload = checkUpload(bytes);
  if (!upload.ok) return { status: "invalid", matches: [], modelUsed: null, message: upload.reason };
  const photoUri = toDataUri(bytes, upload.type);
  const common = { apiKey: deps.apiKey, timeoutMs: deps.visionTimeoutMs, fetchImpl: deps.fetchImpl };

  // Step 1: describe the photo with the first healthy vision model.
  const describe = await runVisionChain(
    deps.chain,
    (modelId) =>
      buildVisionRequest({
        model: modelId,
        instruction: DESCRIBE_INSTRUCTION,
        images: [{ label: "Customer photo", dataUri: photoUri }],
        maxTokens: 512,
        disableThinking: true,
      }),
    {
      ...common,
      accept: (text) => {
        const json = extractJsonObject(text) as { keywords?: unknown } | null;
        return Array.isArray(json?.keywords) && json.keywords.length > 0;
      },
    },
  );
  if (!describe.outcome || !describe.outcome.ok) return unavailable();
  const described = extractJsonObject(describe.outcome.text) as { keywords: unknown[] };
  const keywords = keywordsFrom(
    described.keywords.filter((k): k is string => typeof k === "string").join(" "),
  );

  // Step 2: candidates from the eligible catalogue (never from the model).
  const candidates = selectCandidates(keywords, deps.products, MAX_CANDIDATE_PRODUCTS);
  if (candidates.length === 0) return noMatch(describe.outcome.modelId);

  // Step 3: fetch candidate images from the allowed storage host only.
  const labelled: { label: string; product: Product; image: { bytes: Uint8Array; type: UploadImageType } }[] =
    [];
  // Each product contributes its primary and up to one more gallery image, so a product
  // seen from two angles is not judged from a single photo. Labels map back to the product.
  for (const product of candidates) {
    if (labelled.length >= MAX_CANDIDATE_IMAGES) break;
    for (const url of galleryImagesOf(product).slice(0, MAX_IMAGES_PER_CANDIDATE)) {
      if (labelled.length >= MAX_CANDIDATE_IMAGES) break;
      const image = await deps.fetchCandidateImage(url);
      if (!image) continue;
      labelled.push({ label: CANDIDATE_LABELS[labelled.length], product, image });
    }
  }
  if (labelled.length === 0) return noMatch(describe.outcome.modelId);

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
      ...common,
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

  function noMatch(modelUsed: string): VisualSearchResult {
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

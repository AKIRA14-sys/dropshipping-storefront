/**
 * Store and search product image embeddings in Supabase pgvector (table from migration 020,
 * search function and dimension lock from migration 021).
 *
 * Server-only: uses the service-role admin client. Rows record the model ID, the dimension and
 * the distance operator, so vectors from different models are never compared.
 *
 * Search results are candidates only. The caller must still keep only published, active
 * products and must verify any match before it is shown as a result.
 */

import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { isValidVector, SIGLIP_DIMENSIONS, SIGLIP_DISTANCE_OP, SIGLIP_MODEL_ID } from "@/lib/siglip-client";

export const EMBEDDING_TABLE = "product_image_embeddings";
export const MATCH_FUNCTION = "match_product_image_embeddings";
export const MAX_MATCH_COUNT = 50;

export interface ImageEmbeddingRow {
  product_id: string;
  image_url: string;
  embedding_model: string;
  embedding_dims: number;
  distance_op: typeof SIGLIP_DISTANCE_OP;
  embedding: number[];
}

export interface EmbeddingMatch {
  productId: string;
  imageUrl: string;
  similarity: number;
}

/** Build index rows for one product. Vectors that fail validation are dropped, never stored. */
export function buildEmbeddingRows(
  productId: string,
  items: { imageUrl: string; vector: number[] }[],
): ImageEmbeddingRow[] {
  return items
    .filter((item) => item.imageUrl && isValidVector(item.vector))
    .map((item) => ({
      product_id: productId,
      image_url: item.imageUrl,
      embedding_model: SIGLIP_MODEL_ID,
      embedding_dims: SIGLIP_DIMENSIONS,
      distance_op: SIGLIP_DISTANCE_OP,
      embedding: item.vector,
    }));
}

/** Cosine similarity for unit or non-unit vectors of equal length. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Rank in-memory rows against a query and keep the best image per product, highest first.
 * Used by tests, and as a check on the database result.
 */
export function rankEmbeddingRows(
  query: number[],
  rows: ImageEmbeddingRow[],
  limit: number,
): EmbeddingMatch[] {
  const best = new Map<string, EmbeddingMatch>();
  for (const row of rows) {
    if (row.embedding_model !== SIGLIP_MODEL_ID || row.distance_op !== SIGLIP_DISTANCE_OP) continue;
    const similarity = cosineSimilarity(query, row.embedding);
    const current = best.get(row.product_id);
    if (!current || similarity > current.similarity) {
      best.set(row.product_id, { productId: row.product_id, imageUrl: row.image_url, similarity });
    }
  }
  return [...best.values()].sort((a, b) => b.similarity - a.similarity).slice(0, clampLimit(limit));
}

export function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 1;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_MATCH_COUNT);
}

/** Minimal shape of the admin client used here, so tests can pass a fake. */
export interface EmbeddingDb {
  from(table: string): {
    upsert(
      rows: ImageEmbeddingRow[],
      options: { onConflict: string },
    ): PromiseLike<{ error: { message: string } | null }>;
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: { product_id: string; image_url: string; similarity: number }[] | null;
    error: { message: string } | null;
  }>;
}

export async function upsertEmbeddingRows(
  rows: ImageEmbeddingRow[],
  db: EmbeddingDb | null = getSupabaseAdminClient() as unknown as EmbeddingDb | null,
): Promise<{ ok: true; count: number } | { ok: false; reason: "not-configured" | "write-failed" }> {
  if (rows.length === 0) return { ok: true, count: 0 };
  if (!db) return { ok: false, reason: "not-configured" };
  const { error } = await db
    .from(EMBEDDING_TABLE)
    .upsert(rows, { onConflict: "product_id,image_url,embedding_model" });
  // The error message is not returned: it can include table details.
  return error ? { ok: false, reason: "write-failed" } : { ok: true, count: rows.length };
}

/** Nearest product images for a query vector, best first, one row per image. */
export async function searchEmbeddings(
  query: number[],
  limit: number,
  db: EmbeddingDb | null = getSupabaseAdminClient() as unknown as EmbeddingDb | null,
): Promise<
  | { ok: true; matches: EmbeddingMatch[] }
  | { ok: false; reason: "not-configured" | "query-failed" | "bad-query" }
> {
  if (!isValidVector(query)) return { ok: false, reason: "bad-query" };
  if (!db) return { ok: false, reason: "not-configured" };
  const { data, error } = await db.rpc(MATCH_FUNCTION, {
    query_embedding: query,
    match_count: clampLimit(limit),
    model_id: SIGLIP_MODEL_ID,
  });
  if (error || !Array.isArray(data)) return { ok: false, reason: "query-failed" };
  return {
    ok: true,
    matches: data
      .filter((row) => typeof row.product_id === "string" && typeof row.similarity === "number")
      .map((row) => ({ productId: row.product_id, imageUrl: row.image_url, similarity: row.similarity })),
  };
}

import { NextResponse } from "next/server";
import { getCatalog } from "@/lib/products";
import type { Product } from "@/types/product";
import { embedImages, siglipConfigFromEnv } from "@/lib/siglip-client";
import { searchEmbeddings } from "@/lib/image-embedding-store";
import { fetchStorageImage } from "@/lib/supabase-storage";
import { runVisualSearch } from "@/lib/visual-search-pipeline";
import { MAX_UPLOAD_BYTES } from "@/lib/visual-upload";
import { visionModelChain } from "@/lib/visual-vision";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" } as const;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 12;
const buckets = new Map<string, { count: number; resetAt: number }>();

/** Per-instance fixed-window limit. Serverless instances do not share it, so it is a brake, not a quota. */
function rateLimited(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const key = forwarded.split(",")[0]?.trim() || "anon";
  const now = Date.now();
  if (buckets.size > 5000) buckets.clear();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * Embedding shortlist: SigLIP 2 embeds the customer photo, pgvector returns the nearest catalogue
 * images, and only products in the eligible catalogue are kept. Returns null when embeddings are
 * not configured or the index has no answer, so the vision shortlist runs instead.
 */
async function embeddingShortlist(
  photo: Uint8Array,
  type: "jpeg" | "png" | "webp",
  products: Product[],
): Promise<Product[] | null> {
  const config = siglipConfigFromEnv();
  if (!config) return null;
  const embedded = await embedImages(config, [{ bytes: photo, type }]);
  if (!embedded.ok) return null;
  const search = await searchEmbeddings(embedded.vectors[0], 12);
  if (!search.ok) return null;
  const byId = new Map(products.map((product) => [product.id, product]));
  const picked: Product[] = [];
  for (const match of search.matches) {
    const product = byId.get(match.productId);
    if (product && !picked.includes(product)) picked.push(product);
  }
  return picked.length > 0 ? picked : null;
}

function fetchCandidateImage(url: string) {
  return fetchStorageImage(url, { supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "" });
}

export async function POST(request: Request) {
  if (rateLimited(request)) {
    return json(
      { status: "rate-limited", error: "Too many photo searches. Please wait a minute and try again." },
      429,
    );
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_UPLOAD_BYTES + 64 * 1024) {
    return json({ status: "invalid", error: "The photo is too large. Please use one under 5 MB." }, 413);
  }

  let file: FormDataEntryValue | null;
  try {
    const form = await request.formData();
    file = form.get("photo");
  } catch {
    return json({ status: "invalid", error: "Please upload a photo." }, 400);
  }
  if (!(file instanceof File)) {
    return json({ status: "invalid", error: "Please upload a photo." }, 400);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return json({ status: "invalid", error: "The photo is too large. Please use one under 5 MB." }, 413);
  }
  // The file name and browser MIME type are not used; only the bytes are checked.
  const bytes = new Uint8Array(await file.arrayBuffer());

  const catalog = await getCatalog();
  if (catalog.state === "unavailable" || catalog.state === "not-configured") {
    return json(
      {
        status: "unavailable",
        matches: [],
        fallback: "dhash",
        message: "Products are temporarily unavailable.",
      },
      503,
    );
  }

  const apiKey = process.env.NVIDIA_API_KEY?.trim() ?? "";
  const chain = visionModelChain();
  if (!apiKey || chain.length === 0) {
    return json({
      status: "unavailable",
      matches: [],
      modelUsed: null,
      fallback: "dhash",
      message: "Smart photo search is not configured. Showing a quick visual match instead.",
    });
  }

  try {
    const result = await runVisualSearch(bytes, {
      apiKey,
      chain,
      products: catalog.products,
      fetchCandidateImage,
      embeddingShortlist: (photo, type) => embeddingShortlist(photo, type, catalog.products),
    });
    const status = result.status === "invalid" ? 400 : 200;
    return json(result, status);
  } catch {
    return json(
      {
        status: "unavailable",
        matches: [],
        modelUsed: null,
        fallback: "dhash",
        message: "Smart photo search is unavailable right now. Showing a quick visual match instead.",
      },
      503,
    );
  }
}

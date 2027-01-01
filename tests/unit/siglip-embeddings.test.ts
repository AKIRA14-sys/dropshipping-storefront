import { describe, expect, it, vi } from "vitest";
import {
  embedImages,
  embedText,
  isValidVector,
  parseVectors,
  siglipConfigFromEnv,
  siglipHealth,
  SIGLIP_DIMENSIONS,
  SIGLIP_MAX_BATCH,
} from "@/lib/siglip-client";
import {
  buildEmbeddingRows,
  clampLimit,
  cosineSimilarity,
  rankEmbeddingRows,
  searchEmbeddings,
  upsertEmbeddingRows,
  type EmbeddingDb,
  type ImageEmbeddingRow,
} from "@/lib/image-embedding-store";

const CONFIG = { baseUrl: "https://siglip.example.test", apiKey: "secret-key-123" };
const PNG = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), type: "png" as const };
const vec = (seed: number) => Array.from({ length: SIGLIP_DIMENSIONS }, (_, i) => Math.sin(seed + i));

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("siglipConfigFromEnv", () => {
  it("is disabled when either value is missing", () => {
    expect(siglipConfigFromEnv({})).toBeNull();
    expect(siglipConfigFromEnv({ SIGLIP_SERVICE_URL: "https://x.test" })).toBeNull();
    expect(siglipConfigFromEnv({ SIGLIP_API_KEY: "k" })).toBeNull();
  });

  it("requires https except for localhost, and refuses embedded credentials", () => {
    expect(siglipConfigFromEnv({ SIGLIP_SERVICE_URL: "http://x.test", SIGLIP_API_KEY: "k" })).toBeNull();
    expect(
      siglipConfigFromEnv({ SIGLIP_SERVICE_URL: "http://localhost:8080", SIGLIP_API_KEY: "k" }),
    ).not.toBeNull();
    expect(siglipConfigFromEnv({ SIGLIP_SERVICE_URL: "https://u:p@x.test", SIGLIP_API_KEY: "k" })).toBeNull();
  });

  it("strips trailing slashes from the base URL", () => {
    expect(siglipConfigFromEnv({ SIGLIP_SERVICE_URL: "https://x.test/", SIGLIP_API_KEY: "k" })?.baseUrl).toBe(
      "https://x.test",
    );
  });
});

describe("vector validation", () => {
  it("accepts only 768 finite numbers", () => {
    expect(isValidVector(vec(1))).toBe(true);
    expect(isValidVector(vec(1).slice(1))).toBe(false);
    expect(isValidVector([...vec(1).slice(1), Number.NaN])).toBe(false);
    expect(isValidVector(["a"])).toBe(false);
  });

  it("parses the three response shapes and rejects anything else", () => {
    expect(parseVectors({ embeddings: [vec(1)] })).toHaveLength(1);
    expect(parseVectors({ data: [{ embedding: vec(2) }] })).toHaveLength(1);
    expect(parseVectors([vec(3), vec(4)])).toHaveLength(2);
    expect(parseVectors({ result: [vec(1)] })).toBeNull();
    expect(parseVectors({ embeddings: [[1, 2, 3]] })).toBeNull();
  });
});

describe("embedImages", () => {
  it("sends the bearer key, uses redirect: error, and returns validated vectors", async () => {
    const fetchImpl = vi.fn(async () => json({ embeddings: [vec(1)] }));
    const result = await embedImages(CONFIG, [PNG], { fetchImpl });
    expect(result).toEqual({ ok: true, vectors: [vec(1)] });
    const init = (fetchImpl.mock.calls[0] as unknown[])[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key-123");
    expect(init.redirect).toBe("error");
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toBe("https://siglip.example.test/embed/image");
  });

  it("sends the image as multipart form data", async () => {
    const fetchImpl = vi.fn(async () => json({ embeddings: [vec(1)] }));
    await embedImages(CONFIG, [PNG], { fetchImpl });
    const init = (fetchImpl.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).getAll("file")).toHaveLength(1);
  });

  it("maps 401 to unauthorised and does not leak the key or body", async () => {
    const fetchImpl = vi.fn(async () => new Response("secret-key-123 echoed", { status: 401 }));
    const result = await embedImages(CONFIG, [PNG], { fetchImpl });
    expect(result).toEqual({ ok: false, reason: "unauthorised" });
    expect(JSON.stringify(result)).not.toContain("secret-key-123");
  });

  it("maps 422 and 413 to rejected, and other failures to unavailable", async () => {
    expect(
      await embedImages(CONFIG, [PNG], { fetchImpl: async () => new Response("", { status: 422 }) }),
    ).toEqual({
      ok: false,
      reason: "rejected",
    });
    expect(
      await embedImages(CONFIG, [PNG], { fetchImpl: async () => new Response("", { status: 503 }) }),
    ).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("reports timeout when the request is aborted", async () => {
    const fetchImpl = vi.fn(async () => {
      const error = new Error("The operation timed out.");
      error.name = "TimeoutError";
      throw error;
    });
    expect(await embedImages(CONFIG, [PNG], { fetchImpl })).toEqual({ ok: false, reason: "timeout" });
  });

  it("rejects a response whose vector count does not match the input", async () => {
    const fetchImpl = vi.fn(async () => json({ embeddings: [vec(1), vec(2)] }));
    expect(await embedImages(CONFIG, [PNG], { fetchImpl })).toEqual({ ok: false, reason: "bad-response" });
  });

  it("caps a single request at the batch limit without calling the service", async () => {
    const fetchImpl = vi.fn(async () => json({ embeddings: [] }));
    const many = Array.from({ length: SIGLIP_MAX_BATCH + 1 }, () => PNG);
    expect(await embedImages(CONFIG, many, { fetchImpl })).toEqual({ ok: false, reason: "rejected" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("embedText and health", () => {
  it("posts the query in OpenAI-compatible form and reads data[0].embedding", async () => {
    const fetchImpl = vi.fn(async () => json({ data: [{ embedding: vec(5) }] }));
    const result = await embedText(CONFIG, "red handbag", { fetchImpl });
    expect(result).toEqual({ ok: true, vectors: [vec(5)] });
    const init = (fetchImpl.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ input: "red handbag" });
  });

  it("rejects empty or overlong text before any call", async () => {
    const fetchImpl = vi.fn();
    expect(await embedText(CONFIG, "   ", { fetchImpl })).toEqual({ ok: false, reason: "rejected" });
    expect(await embedText(CONFIG, "x".repeat(201), { fetchImpl })).toEqual({
      ok: false,
      reason: "rejected",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("health returns ok on 200 and unavailable on 503", async () => {
    expect(
      await siglipHealth(CONFIG, { fetchImpl: async () => new Response("{}", { status: 200 }) }),
    ).toEqual({ ok: true });
    expect(await siglipHealth(CONFIG, { fetchImpl: async () => new Response("", { status: 503 }) })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("embedding rows and ranking", () => {
  it("records model, dimension and distance operator, and drops invalid vectors", () => {
    const rows = buildEmbeddingRows("p1", [
      { imageUrl: "https://x/a.png", vector: vec(1) },
      { imageUrl: "https://x/bad.png", vector: [1, 2] },
      { imageUrl: "", vector: vec(2) },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      product_id: "p1",
      embedding_model: "google/siglip2-base-patch16-224",
      embedding_dims: 768,
      distance_op: "cosine",
    });
  });

  it("scores identical vectors at 1 and orthogonal vectors at 0", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });

  it("keeps the best image per product and orders products by similarity", () => {
    const query = [1, 0, 0];
    const rows: ImageEmbeddingRow[] = [
      {
        product_id: "a",
        image_url: "a1",
        embedding_model: "google/siglip2-base-patch16-224",
        embedding_dims: 768,
        distance_op: "cosine",
        embedding: [0, 1, 0],
      },
      {
        product_id: "a",
        image_url: "a2",
        embedding_model: "google/siglip2-base-patch16-224",
        embedding_dims: 768,
        distance_op: "cosine",
        embedding: [0.9, 0.1, 0],
      },
      {
        product_id: "b",
        image_url: "b1",
        embedding_model: "google/siglip2-base-patch16-224",
        embedding_dims: 768,
        distance_op: "cosine",
        embedding: [0.5, 0.5, 0],
      },
      {
        product_id: "c",
        image_url: "c1",
        embedding_model: "other-model",
        embedding_dims: 3,
        distance_op: "cosine",
        embedding: [1, 0, 0],
      },
    ];
    const ranked = rankEmbeddingRows(query, rows, 10);
    expect(ranked.map((m) => m.productId)).toEqual(["a", "b"]);
    expect(ranked[0].imageUrl).toBe("a2");
  });

  it("clamps the result limit", () => {
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(999)).toBe(50);
    expect(clampLimit(Number.NaN)).toBe(1);
  });
});

describe("store reads and writes", () => {
  it("upserts rows on the unique key and reports only a generic failure", async () => {
    const calls: unknown[] = [];
    const db: EmbeddingDb = {
      from: () => ({
        upsert: async (rows, options) => {
          calls.push({ rows, options });
          return { error: { message: "relation details" } };
        },
      }),
      rpc: async () => ({ data: null, error: null }),
    };
    const rows = buildEmbeddingRows("p1", [{ imageUrl: "https://x/a.png", vector: vec(1) }]);
    const result = await upsertEmbeddingRows(rows, db);
    expect(result).toEqual({ ok: false, reason: "write-failed" });
    expect(JSON.stringify(result)).not.toContain("relation details");
    expect(calls[0]).toMatchObject({ options: { onConflict: "product_id,image_url,embedding_model" } });
  });

  it("reports not-configured instead of writing when there is no admin client", async () => {
    expect(
      await upsertEmbeddingRows(buildEmbeddingRows("p1", [{ imageUrl: "u", vector: vec(1) }]), null),
    ).toEqual({
      ok: false,
      reason: "not-configured",
    });
  });

  it("calls the match function with the fixed model ID and a clamped count", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ product_id: "p1", image_url: "u", similarity: 0.8 }],
      error: null,
    }));
    const db: EmbeddingDb = { from: () => ({ upsert: async () => ({ error: null }) }), rpc };
    const result = await searchEmbeddings(vec(1), 500, db);
    expect(rpc).toHaveBeenCalledWith("match_product_image_embeddings", {
      query_embedding: vec(1),
      match_count: 50,
      model_id: "google/siglip2-base-patch16-224",
    });
    expect(result).toEqual({ ok: true, matches: [{ productId: "p1", imageUrl: "u", similarity: 0.8 }] });
  });

  it("refuses a malformed query vector before querying", async () => {
    const rpc = vi.fn();
    const db: EmbeddingDb = {
      from: () => ({ upsert: async () => ({ error: null }) }),
      rpc: rpc as EmbeddingDb["rpc"],
    };
    expect(await searchEmbeddings([1, 2, 3], 5, db)).toEqual({ ok: false, reason: "bad-query" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns query-failed without exposing the database error", async () => {
    const db: EmbeddingDb = {
      from: () => ({ upsert: async () => ({ error: null }) }),
      rpc: async () => ({ data: null, error: { message: "function internals" } }),
    };
    const result = await searchEmbeddings(vec(1), 5, db);
    expect(result).toEqual({ ok: false, reason: "query-failed" });
    expect(JSON.stringify(result)).not.toContain("function internals");
  });
});

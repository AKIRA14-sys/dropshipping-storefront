import { describe, expect, it, vi } from "vitest";
import {
  buildVisionRequest,
  extractJsonObject,
  keywordsFrom,
  selectCandidates,
  validateVerification,
} from "@/lib/visual-model";
import {
  callVisionModel,
  runVisionChain,
  supportsImageInput,
  visionDiagnostics,
  visionModelChain,
} from "@/lib/visual-vision";
import { checkUpload, detectImageType, MAX_UPLOAD_BYTES } from "@/lib/visual-upload";
import {
  galleryImagesOf,
  isAllowedCandidateUrl,
  MAX_SHORTLIST_PRODUCTS,
  productListLine,
  runVisualSearch,
  shortlistBatches,
  type VisualSearchDeps,
} from "@/lib/visual-search-pipeline";
import type { Product } from "@/types/product";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const SUPABASE = "https://proj.supabase.co";

function product(overrides: Partial<Product> & { id: string; name: string }): Product {
  return {
    slug: overrides.id,
    description: "",
    brand: null,
    price_ngn: 10000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "c",
    category_slug: "fashion",
    category_name: "Fashion",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: null,
    image_url: `${SUPABASE}/storage/v1/object/public/p/${overrides.id}.jpg`,
    images: [],
    variants: [],
    search_terms: [],
    ...overrides,
  } as unknown as Product;
}

function chatReply(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("multimodal request construction", () => {
  it("puts each image as an image_url part with a data URI, labels first, instruction last", () => {
    const body = buildVisionRequest({
      model: "m",
      instruction: "Answer JSON",
      images: [
        { label: "Customer photo", dataUri: "data:image/jpeg;base64,AAA" },
        { label: "C1", dataUri: "data:image/png;base64,BBB" },
      ],
      maxTokens: 512,
      disableThinking: true,
    }) as { messages: { content: { type: string; text?: string; image_url?: { url: string } }[] }[] };
    const parts = body.messages[0].content;
    expect(parts.map((p) => p.type)).toEqual(["text", "image_url", "text", "image_url", "text"]);
    expect(parts[1].image_url?.url).toBe("data:image/jpeg;base64,AAA");
    expect(parts[3].image_url?.url).toBe("data:image/png;base64,BBB");
    expect(parts[4].text).toBe("Answer JSON");
    expect(body).toMatchObject({
      max_tokens: 512,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    });
  });

  it("omits thinking flags when not requested", () => {
    const body = buildVisionRequest({
      model: "m",
      instruction: "x",
      images: [],
      maxTokens: 10,
      disableThinking: false,
    });
    expect(body).not.toHaveProperty("chat_template_kwargs");
  });
});

describe("capability detection and routing", () => {
  it("accepts only allowlisted image-capable models", () => {
    expect(supportsImageInput("nvidia/nemotron-3-nano-omni-30b-a3b-reasoning")).toBe(true);
    expect(supportsImageInput("meta/llama-3.2-11b-vision-instruct")).toBe(true);
    expect(supportsImageInput("nvidia/nemotron-3.5-bolt-e4b")).toBe(false);
    expect(supportsImageInput("constructor")).toBe(false);
  });

  it("builds the chain from NVIDIA_MODEL_VISION first, de-duplicated, without touching chat models", () => {
    const chain = visionModelChain({
      NVIDIA_MODEL_VISION: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      NVIDIA_MODEL_VISION_FALLBACKS:
        "meta/llama-3.2-11b-vision-instruct, nvidia/nemotron-3-nano-omni-30b-a3b-reasoning,",
      NVIDIA_MODEL_CHAT: "nvidia/nemotron-3.5-bolt-e4b",
    });
    expect(chain.map((c) => c.id)).toEqual([
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      "meta/llama-3.2-11b-vision-instruct",
    ]);
  });

  it("reports diagnostics without any key material", () => {
    const secret = "nvapi-SECRET-VALUE-123";
    const diagnostics = visionDiagnostics({
      NVIDIA_API_KEY: secret,
      NVIDIA_MODEL_VISION: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      NVIDIA_MODEL_VISION_FALLBACKS: "qwen/qwen2.5-vl-72b-instruct",
    });
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatchObject({ provider: "nvidia", imageSupport: true, configured: true });
    expect(JSON.stringify(diagnostics)).not.toContain(secret);
  });

  it("refuses to call a model that is not image-capable", async () => {
    const fetchImpl = vi.fn();
    const outcome = await callVisionModel("nvidia/nemotron-3.5-bolt-e4b", {}, { apiKey: "k", fetchImpl });
    expect(outcome).toMatchObject({ ok: false, reason: "image-unsupported" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("upload validation", () => {
  it("detects formats by magic bytes, not by declared type", () => {
    expect(detectImageType(JPEG)).toBe("jpeg");
    expect(detectImageType(PNG)).toBe("png");
    expect(detectImageType(WEBP)).toBe("webp");
    expect(detectImageType(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
  });

  it("rejects empty, oversize, and unknown files with the right status", () => {
    expect(checkUpload(new Uint8Array())).toMatchObject({ ok: false, status: 400 });
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    big.set(JPEG, 0);
    expect(checkUpload(big)).toMatchObject({ ok: false, status: 413 });
    expect(checkUpload(new TextEncoder().encode("hello"))).toMatchObject({ ok: false, status: 400 });
    expect(checkUpload(JPEG)).toMatchObject({ ok: true, type: "jpeg" });
  });

  it("only allows candidate fetches from the Supabase public storage path", () => {
    expect(isAllowedCandidateUrl(`${SUPABASE}/storage/v1/object/public/p/a.jpg`, SUPABASE)).toBe(true);
    expect(isAllowedCandidateUrl("https://evil.example/x.jpg", SUPABASE)).toBe(false);
    expect(isAllowedCandidateUrl(`${SUPABASE}/storage/v1/object/private/a.jpg`, SUPABASE)).toBe(false);
    expect(isAllowedCandidateUrl("http://proj.supabase.co/storage/v1/object/public/a.jpg", SUPABASE)).toBe(
      false,
    );
  });
});

describe("embedding-free candidate matching and gallery coverage", () => {
  it("extracts keywords and ranks only products that overlap", () => {
    const keywords = keywordsFrom("Red leather belt, the product photo");
    expect(keywords).toEqual(expect.arrayContaining(["red", "leather", "belt"]));
    expect(keywords).not.toContain("the");
    const products = [
      product({ id: "a", name: "Leather Handbag" }),
      product({ id: "b", name: "Cotton Shirt" }),
      product({ id: "c", name: "Red Leather Belt" }),
    ];
    const ids = selectCandidates(keywords, products).map((p) => p.id);
    expect(ids).toEqual(["c", "a"]);
  });

  it("returns every gallery image, deduplicated, not only the card image", () => {
    const p = product({
      id: "g",
      name: "Gallery",
      card_image_url: `${SUPABASE}/storage/v1/object/public/p/card.jpg`,
      image_url: `${SUPABASE}/storage/v1/object/public/p/main.jpg`,
      images: [
        { image_url: `${SUPABASE}/storage/v1/object/public/p/side.jpg` },
        { image_url: `${SUPABASE}/storage/v1/object/public/p/main.jpg` },
      ] as Product["images"],
    });
    expect(galleryImagesOf(p)).toHaveLength(3);
  });
});

describe("verification validation", () => {
  it("drops IDs that were not offered, low-confidence matches, and clamps confidence", () => {
    const verdict = validateVerification(
      {
        matches: [
          { product_id: "C1", confidence: 0.92, reason: "same bag" },
          { product_id: "C9", confidence: 0.99, reason: "invented" },
          { product_id: "C2", confidence: 0.3, reason: "weak" },
          { product_id: "C2", confidence: 7, reason: "clamped" },
        ],
      },
      ["C1", "C2"],
    );
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.matches.map((m) => m.productId)).toEqual(["C2", "C1"]);
    expect(verdict.matches[0].confidence).toBe(1);
  });

  it("reports no confident match when nothing qualifies, and rejects non-object answers", () => {
    expect(validateVerification({ matches: [] }, ["C1"])).toEqual({
      ok: true,
      matches: [],
      noConfidentMatch: true,
    });
    expect(validateVerification("text", ["C1"])).toMatchObject({ ok: false });
  });

  it("extracts JSON from fenced answers and returns null when absent", () => {
    expect(extractJsonObject('```json\n{"keywords":["bag"]}\n```')).toEqual({ keywords: ["bag"] });
    expect(extractJsonObject("no json here")).toBeNull();
  });
});

describe("fallback and escalation", () => {
  it("calls only the first healthy model and does not touch the second", async () => {
    const fetchImpl = vi.fn(async () => chatReply('{"keywords":["bag"]}'));
    const result = await runVisionChain(
      [
        { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", imageSupport: true },
        { id: "meta/llama-3.2-11b-vision-instruct", imageSupport: true },
      ],
      () => ({}),
      { apiKey: "k", accept: () => true, fetchImpl },
    );
    expect(result.outcome?.ok && result.outcome.modelId).toBe(
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("escalates to the next model after a failure", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("nope", { status: 500 }))
      .mockResolvedValueOnce(chatReply('{"keywords":["bag"]}'));
    const result = await runVisionChain(
      [
        { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", imageSupport: true },
        { id: "meta/llama-3.2-11b-vision-instruct", imageSupport: true },
      ],
      () => ({}),
      { apiKey: "k", accept: () => true, fetchImpl },
    );
    expect(result.attempts[0]).toMatchObject({ ok: false, reason: "http-error" });
    expect(result.outcome?.ok && result.outcome.modelId).toBe("meta/llama-3.2-11b-vision-instruct");
  });

  it("maps timeouts and rate limits to sanitised reasons", async () => {
    const timeout = await callVisionModel(
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      {},
      {
        apiKey: "k",
        timeoutMs: 1,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(Object.assign(new Error("x"), { name: "AbortError" })),
            );
          }),
      },
    );
    expect(timeout).toMatchObject({ ok: false, reason: "timeout" });
    const limited = await callVisionModel(
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      {},
      { apiKey: "k", fetchImpl: async () => new Response("", { status: 429 }) },
    );
    expect(limited).toMatchObject({ ok: false, reason: "rate-limited" });
  });

  it("reports not-configured when no key is set, without calling the network", async () => {
    const fetchImpl = vi.fn();
    const outcome = await callVisionModel(
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      {},
      { apiKey: "", fetchImpl },
    );
    expect(outcome).toMatchObject({ ok: false, reason: "not-configured" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

function bodyTexts(fetchImpl: ReturnType<typeof vi.fn>, call: number): string[] {
  const init = (fetchImpl.mock.calls[call] as unknown[])[1] as RequestInit;
  const body = JSON.parse(String(init.body)) as { messages: { content: { text?: string }[] }[] };
  return body.messages[0].content.map((p) => p.text ?? "");
}

describe("end-to-end pipeline with mocked model and storage", () => {
  const chain = [{ id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", imageSupport: true }];
  const products = [
    product({ id: "bag-1", name: "Leather Handbag", price_ngn: 25000 }),
    product({ id: "shirt", name: "Cotton Shirt" }),
    product({ id: "bag-2", name: "Canvas Handbag", variantsUnverified: true } as Partial<Product> & {
      id: string;
      name: string;
    }),
  ];

  function deps(fetchImpl: typeof fetch, extra: Partial<VisualSearchDeps> = {}): VisualSearchDeps {
    return {
      apiKey: "k",
      chain,
      products,
      fetchCandidateImage: vi.fn(async () => ({ bytes: PNG, type: "png" as const })),
      fetchImpl,
      ...extra,
    };
  }

  it("returns real catalogue data for a verified match, ignoring model-supplied prices and IDs", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1","P3"]}'))
      .mockResolvedValueOnce(
        chatReply(
          JSON.stringify({
            matches: [
              { product_id: "C1", confidence: 0.9, reason: "same bag", price_ngn: 1, url: "https://evil" },
              { product_id: "bag-1", confidence: 0.99, reason: "raw id" },
            ],
          }),
        ),
      );
    const result = await runVisualSearch(JPEG, deps(fetchImpl));
    expect(result.status).toBe("matched");
    if (result.status !== "matched") return;
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ id: "bag-1", priceNgn: 25000, purchasable: true });
    expect(result.matches[0].imageUrl).toContain("bag-1.jpg");
  });

  it("sends the customer photo and labelled candidate images in one multi-image request", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1","P3"]}'))
      .mockResolvedValueOnce(chatReply('{"matches":[]}'));
    await runVisualSearch(JPEG, deps(fetchImpl));
    const verifyBody = JSON.parse(
      String(
        (fetchImpl.mock.calls[1] as unknown[])[1] &&
          ((fetchImpl.mock.calls[1] as unknown[])[1] as RequestInit).body,
      ),
    );
    const parts = verifyBody.messages[0].content as { type: string; text?: string }[];
    const imageParts = parts.filter((p) => p.type === "image_url");
    expect(imageParts.length).toBeGreaterThanOrEqual(2);
    expect(parts.filter((p) => p.type === "text").map((p) => p.text)).toEqual(
      expect.arrayContaining(["Customer photo:", "C1:", "C2:"]),
    );
  });

  it("shows no-match when verification finds nothing confident, with the required wording", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1","P3"]}'))
      .mockResolvedValueOnce(
        chatReply('{"matches":[{"product_id":"C1","confidence":0.2,"reason":"unsure"}]}'),
      );
    const result = await runVisualSearch(JPEG, deps(fetchImpl));
    expect(result).toMatchObject({
      status: "no-match",
      message: "No close product match found. Try another picture or browse the store.",
    });
  });

  it("returns no-match when the shortlist finds nothing in the catalogue", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(chatReply('{"candidates":[]}'));
    const result = await runVisualSearch(JPEG, deps(fetchImpl));
    expect(result.status).toBe("no-match");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("falls back to dHash (unavailable) when every vision model fails, never inventing matches", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 }));
    const result = await runVisualSearch(JPEG, deps(fetchImpl));
    expect(result).toMatchObject({ status: "unavailable", fallback: "dhash", matches: [] });
  });

  it("verifies a product through its second gallery image when the first cannot be fetched", async () => {
    const multi = product({
      id: "multi",
      name: "Leather Handbag Gallery",
      image_url: `${SUPABASE}/storage/v1/object/public/p/first.jpg`,
      images: [
        {
          id: "i1",
          image_url: `${SUPABASE}/storage/v1/object/public/p/first.jpg`,
          alt_text: "a",
          sort_order: 0,
        },
        {
          id: "i2",
          image_url: `${SUPABASE}/storage/v1/object/public/p/second.jpg`,
          alt_text: "b",
          sort_order: 1,
        },
      ] as Product["images"],
    } as Partial<Product> & { id: string; name: string });
    const fetchCandidateImage = vi.fn(async (url: string) =>
      url.endsWith("first.jpg") ? null : { bytes: PNG, type: "png" as const },
    );
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1","P3"]}'))
      .mockResolvedValueOnce(
        chatReply('{"matches":[{"product_id":"C1","confidence":0.9,"reason":"same bag"}]}'),
      );
    const result = await runVisualSearch(JPEG, deps(fetchImpl, { products: [multi], fetchCandidateImage }));
    expect(result.status).toBe("matched");
    expect(fetchCandidateImage).toHaveBeenCalledWith(`${SUPABASE}/storage/v1/object/public/p/second.jpg`);
    const verifyBody = JSON.parse(
      String(
        (fetchImpl.mock.calls[1] as unknown[])[1] &&
          ((fetchImpl.mock.calls[1] as unknown[])[1] as RequestInit).body,
      ),
    );
    const imageParts = (verifyBody.messages[0].content as { type: string }[]).filter(
      (p) => p.type === "image_url",
    );
    // Customer photo plus exactly one candidate image (the fetchable second one).
    expect(imageParts).toHaveLength(2);
  });

  it("reports a product once when two labels show it, at its best confidence", async () => {
    const multi = product({
      id: "dup",
      name: "Leather Handbag Pair",
      image_url: `${SUPABASE}/storage/v1/object/public/p/a.jpg`,
      images: [
        { id: "i1", image_url: `${SUPABASE}/storage/v1/object/public/p/a.jpg`, alt_text: "a", sort_order: 0 },
        { id: "i2", image_url: `${SUPABASE}/storage/v1/object/public/p/b.jpg`, alt_text: "b", sort_order: 1 },
      ] as Product["images"],
    } as Partial<Product> & { id: string; name: string });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1","P3"]}'))
      .mockResolvedValueOnce(
        chatReply(
          '{"matches":[{"product_id":"C1","confidence":0.7,"reason":"front"},{"product_id":"C2","confidence":0.95,"reason":"side"}]}',
        ),
      );
    const result = await runVisualSearch(JPEG, deps(fetchImpl, { products: [multi] }));
    expect(result.status).toBe("matched");
    if (result.status !== "matched") return;
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ id: "dup", confidence: 0.95 });
  });

  it("finds a product whose name shares no words with the photo description, by reading the catalogue", async () => {
    const odd = product({ id: "odd", name: "Zephyr Lamp 7", category_name: "Lighting" });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1"]}'))
      .mockResolvedValueOnce(
        chatReply('{"matches":[{"product_id":"C1","confidence":0.9,"reason":"same lamp"}]}'),
      );
    const result = await runVisualSearch(JPEG, deps(fetchImpl, { products: [odd] }));
    expect(result.status).toBe("matched");
    if (result.status !== "matched") return;
    expect(result.matches[0]).toMatchObject({ id: "odd" });
    const shortlistText = bodyTexts(fetchImpl, 0).join("\n");
    expect(shortlistText).toContain("P1: Zephyr Lamp 7 | Lighting");
  });

  it("ignores shortlist labels that were not shown, and verifies at most three products", async () => {
    const many = Array.from({ length: 5 }, (_, i) => product({ id: `p${i}`, name: `Item ${i}` }));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P9","P1","P2","P3","P4","P5"]}'))
      .mockResolvedValueOnce(chatReply('{"matches":[]}'));
    await runVisualSearch(JPEG, deps(fetchImpl, { products: many }));
    const labels = bodyTexts(fetchImpl, 1).filter((t) => /^C\d:$/.test(t));
    expect(labels).toEqual(["C1:", "C2:", "C3:"]);
  });

  it("splits a large catalogue into batches of 120 and caps the total read at 1000", () => {
    const big = Array.from({ length: 1200 }, (_, i) => product({ id: `b${i}`, name: `Item ${i}` }));
    const batches = shortlistBatches(big);
    expect(MAX_SHORTLIST_PRODUCTS).toBe(1000);
    expect(batches).toHaveLength(9);
    expect(batches.slice(0, 8).every((b) => b.length === 120)).toBe(true);
    expect(batches[8]).toHaveLength(40);
    expect(batches.flat()).toHaveLength(MAX_SHORTLIST_PRODUCTS);
  });

  it("keeps candidates from readable batches when a later batch fails", async () => {
    const wide = Array.from({ length: 130 }, (_, i) =>
      product({ id: `w${i}`, name: i === 0 ? "Zephyr Lamp 7" : `Filler ${i}` }),
    );
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const text = String(init?.body ?? "");
      if (text.includes("Filler 125")) return new Response("", { status: 503 });
      if (text.includes("Store products")) return chatReply('{"candidates":["P1"]}');
      return chatReply('{"matches":[{"product_id":"C1","confidence":0.9,"reason":"same lamp"}]}');
    });
    const result = await runVisualSearch(
      JPEG,
      deps(fetchImpl as unknown as typeof fetch, { products: wide }),
    );
    expect(result.status).toBe("matched");
    if (result.status !== "matched") return;
    expect(result.matches[0]).toMatchObject({ id: "w0" });
  });

  it("strips control characters and trims long names in the product list line", () => {
    const line = productListLine(product({ id: "x", name: `Bad\u0007Name ${"a".repeat(200)}` }), "P7");
    expect(line.startsWith("P7: Bad Name ")).toBe(true);
    expect(line.length).toBeLessThan(120);
    expect([...line].some((ch) => ch.charCodeAt(0) < 32)).toBe(false);
  });

  it("does not start a vision attempt after the deadline has passed", async () => {
    const fetchImpl = vi.fn(async () => chatReply("{}"));
    const result = await runVisionChain(
      [{ id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", imageSupport: true }],
      () => ({}),
      { apiKey: "k", fetchImpl, deadline: Date.now() - 1, accept: () => true },
    );
    expect(result.outcome).toBeNull();
    expect(result.attempts[0]).toMatchObject({ ok: false, reason: "timeout" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("uses the embedding shortlist and skips the vision shortlist when it finds products", async () => {
    const embeddingShortlist = vi.fn(async () => [products[0]]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        chatReply('{"matches":[{"product_id":"C1","confidence":0.9,"reason":"same bag"}]}'),
      );
    const result = await runVisualSearch(JPEG, deps(fetchImpl, { embeddingShortlist }));
    expect(embeddingShortlist).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // verify only, no vision shortlist call
    expect(result).toMatchObject({
      status: "matched",
      modelUsed: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    });
  });

  it("falls back to the vision shortlist when the embedding shortlist returns nothing", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1"]}'))
      .mockResolvedValueOnce(chatReply('{"matches":[]}'));
    const result = await runVisualSearch(JPEG, deps(fetchImpl, { embeddingShortlist: async () => null }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("no-match");
  });

  it("falls back to the vision shortlist when the embedding shortlist throws", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatReply('{"candidates":["P1"]}'))
      .mockResolvedValueOnce(chatReply('{"matches":[]}'));
    const result = await runVisualSearch(
      JPEG,
      deps(fetchImpl, {
        embeddingShortlist: async () => {
          throw new Error("service down");
        },
      }),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("no-match");
  });

  it("rejects an invalid upload before any network call", async () => {
    const fetchImpl = vi.fn();
    const result = await runVisualSearch(new TextEncoder().encode("not an image"), deps(fetchImpl));
    expect(result.status).toBe("invalid");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

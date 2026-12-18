import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 8 / regression 16: catalog selects must degrade gracefully when variant
 * embeds are rejected (e.g. "permission denied for table product_variants"),
 * and a database failure must never masquerade as an empty catalogue or a 404.
 */
const supabaseMock = vi.hoisted(() => {
  interface MockResponse {
    data: unknown;
    error: { message?: string; code?: string } | null;
  }
  const state: {
    queue: MockResponse[];
    fallback: MockResponse;
    selects: string[];
    probeResponse: MockResponse;
    globalResponse: MockResponse;
  } = {
    queue: [],
    fallback: { data: null, error: null },
    selects: [],
    // Default: pre-order contract absent (today's database) — probe never
    // consumes the scenario queue.
    probeResponse: {
      data: null,
      error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
    },
    globalResponse: { data: { pre_order_enabled: false }, error: null },
  };
  function chainable() {
    let pendingProbe: MockResponse | null = null;
    const chain: unknown = new Proxy(function () {} as object, {
      get(_target, prop) {
        if (prop === "then") {
          const response: MockResponse = pendingProbe
            ? pendingProbe
            : state.queue.length
              ? (state.queue.shift() as MockResponse)
              : state.fallback;
          pendingProbe = null;
          return (onFulfilled?: unknown, onRejected?: unknown) =>
            Promise.resolve(response).then(onFulfilled as never, onRejected as never);
        }
        if (prop === "select") {
          return (arg: string) => {
            if (String(arg) === "fulfilment_type") pendingProbe = state.probeResponse;
            else if (String(arg) === "pre_order_enabled") pendingProbe = state.globalResponse;
            else state.selects.push(String(arg));
            return chain;
          };
        }
        return () => chain;
      },
      apply() {
        return chain;
      },
    });
    return chain;
  }
  return {
    state,
    makeClient: () => ({
      from: () => chainable(),
      rpc: () => chainable(),
    }),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => supabaseMock.makeClient(),
  isSupabaseConfigured: () => true,
}));

afterEach(() => {
  vi.restoreAllMocks();
  supabaseMock.state.queue = [];
  supabaseMock.state.selects = [];
});

function freshProducts() {
  vi.resetModules();
  return import("@/lib/products");
}

function variantRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "p-1",
    slug: "camera-pro",
    name: "Camera Pro",
    price_ngn: 150000,
    stock_quantity: 4,
    category_id: "cat-1",
    attributes: {},
    categories: { slug: "electronics", name: "Electronics", active: true },
    subcategories: null,
    product_images: [],
    product_variants: [
      {
        id: "v-1",
        label: "Black",
        sku: "CAM-BLK",
        options: { colour: "Black" },
        price_ngn: 150000,
        stock_quantity: 4,
        active: true,
      },
    ],
    product_variant_options: [],
    ...overrides,
  };
}

describe("catalog select fallback ladder", () => {
  it("drops the product_variants embed and marks variants unverified when it is rejected", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "permission denied for table product_variants", code: "42501" } },
      {
        data: [variantRow({ product_variants: undefined })],
        error: null,
      },
    ];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products).toHaveLength(1);
    expect(result.products[0]?.variantsUnverified).toBe(true);
    // the successful select must not embed product_variants at all
    const lastSelect = supabaseMock.state.selects.at(-1) ?? "";
    expect(lastSelect).not.toMatch(/product_variants\(/);
  });

  it("skips the legacy rung when product_variants itself is implicated", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "permission denied for table product_variants", code: "42501" } },
      { data: [variantRow({ product_variants: undefined })], error: null },
    ];
    const { getCatalog } = await freshProducts();
    await getCatalog();
    // exactly two selects: full (failed) then the no-variants rung (succeeded)
    expect(supabaseMock.state.selects).toHaveLength(2);
  });

  it("still drops only product_variant_options on databases missing migration 012", async () => {
    supabaseMock.state.queue = [
      {
        data: null,
        error: { message: 'relation "public.product_variant_options" does not exist', code: "42P01" },
      },
      { data: [variantRow()], error: null },
    ];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products[0]?.variantsUnverified).toBeFalsy();
    expect(result.products[0]?.variants.map((variant) => variant.id)).toEqual(["v-1"]);
    const lastSelect = supabaseMock.state.selects.at(-1) ?? "";
    expect(lastSelect).not.toMatch(/product_variant_options/);
    expect(lastSelect).toMatch(/product_variants\(/);
  });

  it("falls back to the base select when product_images is also rejected", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "permission denied for table product_variants", code: "42501" } },
      { data: null, error: { message: "permission denied for table product_images", code: "42501" } },
      {
        data: [variantRow({ product_variants: undefined, product_images: undefined, image_url: "/img.jpg" })],
        error: null,
      },
    ];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products[0]?.variantsUnverified).toBe(true);
    expect(result.products[0]?.image_url).toBe("/img.jpg");
    const lastSelect = supabaseMock.state.selects.at(-1) ?? "";
    expect(lastSelect).not.toMatch(/product_images\(/);
    expect(lastSelect).not.toMatch(/product_variants\(/);
  });

  it("keeps verified purchases on the normal path when the full select works", async () => {
    supabaseMock.state.queue = [{ data: [variantRow()], error: null }];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products[0]?.variantsUnverified).toBeFalsy();
    expect(result.products[0]?.variants).toHaveLength(1);
    expect(supabaseMock.state.selects).toHaveLength(1);
  });

  it("does not swallow non-embed database failures as an empty catalogue", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "permission denied for table products", code: "42501" } },
    ];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("unavailable");
    // one honest failure, no misleading empty state
    expect(supabaseMock.state.selects).toHaveLength(1);
  });
});

describe("product detail tri-state (regression 16)", () => {
  it("returns not-found only for genuinely missing slugs", async () => {
    supabaseMock.state.fallback = { data: null, error: null };
    const { getProductDetailBySlug } = await freshProducts();
    const detail = await getProductDetailBySlug("does-not-exist");
    expect(detail.state).toBe("not-found");
  });

  it("returns ready with the mapped product when the row exists", async () => {
    supabaseMock.state.queue = [{ data: variantRow(), error: null }];
    const { getProductDetailBySlug } = await freshProducts();
    const detail = await getProductDetailBySlug("camera-pro");
    expect(detail.state).toBe("ready");
    if (detail.state === "ready") {
      expect(detail.product.slug).toBe("camera-pro");
      expect(detail.product.variantsUnverified).toBeFalsy();
    }
  });

  it("returns unavailable on database errors instead of a false 404", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "permission denied for table products", code: "42501" } },
    ];
    const { getProductDetailBySlug } = await freshProducts();
    const detail = await getProductDetailBySlug("camera-pro");
    expect(detail.state).toBe("unavailable");
  });

  it("marks unverified variants when only degraded rungs succeed", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "permission denied for table product_variants", code: "42501" } },
      { data: variantRow({ product_variants: undefined }), error: null },
    ];
    const { getProductDetailBySlug } = await freshProducts();
    const detail = await getProductDetailBySlug("camera-pro");
    expect(detail.state).toBe("ready");
    if (detail.state === "ready") {
      expect(detail.product.variantsUnverified).toBe(true);
    }
  });
});

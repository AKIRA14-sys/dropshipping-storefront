import { afterEach, describe, expect, it, vi } from "vitest";
import { PRE_ORDER_PRODUCT_COLUMNS } from "@/lib/preorder-contract";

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
  const completeProbeRow = {
    fulfilment_type: "in_stock",
    preorder_enabled: false,
    preorder_delivery_min_days: null,
    preorder_delivery_max_days: null,
    preorder_message: "",
  };
  const state: {
    queue: MockResponse[];
    fallback: MockResponse;
    selects: string[];
    probeResponse: MockResponse;
    contractProbeResponse: MockResponse;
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
    contractProbeResponse: { data: [completeProbeRow], error: null },
    globalResponse: { data: { preorder_enabled: false }, error: null },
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
            else if (String(arg) === PRE_ORDER_PRODUCT_COLUMNS) pendingProbe = state.contractProbeResponse;
            else if (String(arg) === "preorder_enabled") pendingProbe = state.globalResponse;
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
    completeProbeRow,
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
  supabaseMock.state.probeResponse = {
    data: null,
    error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
  };
  supabaseMock.state.contractProbeResponse = { data: [supabaseMock.completeProbeRow], error: null };
  supabaseMock.state.globalResponse = { data: { preorder_enabled: false }, error: null };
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
  it("preserves normalized fulfilment data on a fresh catalogue fetch", async () => {
    supabaseMock.state.probeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    supabaseMock.state.contractProbeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    supabaseMock.state.globalResponse = { data: { preorder_enabled: true }, error: null };
    supabaseMock.state.queue = [
      {
        data: [
          variantRow({
            stock_quantity: 0,
            fulfilment_type: "pre_order",
            preorder_enabled: true,
            preorder_delivery_min_days: 14,
            preorder_delivery_max_days: 25,
            preorder_message: "Ordered from our overseas supplier.",
          }),
        ],
        error: null,
      },
    ];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products[0]?.fulfilment).toEqual({
      fulfilmentType: "pre_order",
      preorderEnabled: true,
      minDeliveryDays: 14,
      maxDeliveryDays: 25,
      preorderMessage: "Ordered from our overseas supplier.",
    });
    expect(result.products[0]?.stock_quantity).toBe(0);
  });

  it("re-reads the per-product switch and keeps a paused pre-order identifiable", async () => {
    supabaseMock.state.probeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    supabaseMock.state.contractProbeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    const preOrder = variantRow({
      id: "preorder",
      slug: "preorder-camera",
      stock_quantity: 0,
      fulfilment_type: "pre_order",
      preorder_enabled: true,
      preorder_delivery_min_days: 14,
      preorder_delivery_max_days: 25,
      preorder_message: "",
    });
    const regular = variantRow({
      id: "regular",
      slug: "regular-camera",
      fulfilment_type: "in_stock",
      preorder_enabled: false,
      preorder_delivery_min_days: null,
      preorder_delivery_max_days: null,
      preorder_message: "",
    });
    supabaseMock.state.queue = [{ data: [preOrder, regular], error: null }];
    const { getProductsByIds } = await freshProducts();
    const enabled = await getProductsByIds(["preorder", "regular"]);
    expect(enabled?.map((product) => product.id).sort()).toEqual(["preorder", "regular"]);

    supabaseMock.state.queue = [
      { data: [{ ...preOrder, preorder_enabled: false }, regular], error: null },
    ];
    const paused = await getProductsByIds(["preorder", "regular"]);
    expect(paused?.map((product) => product.id).sort()).toEqual(["preorder", "regular"]);
    expect(paused?.find((product) => product.id === "preorder")?.fulfilment?.preorderEnabled).toBe(false);
  });

  it("falls back to the base select after a PostgREST schema-cache miss", async () => {
    supabaseMock.state.probeResponse = {
      data: null,
      error: {
        message: "Could not find the 'fulfilment_type' column of 'products' in the schema cache",
        code: "PGRST204",
      },
    };
    supabaseMock.state.queue = [{ data: [variantRow()], error: null }];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products.map((product) => product.id)).toEqual(["p-1"]);
    expect(supabaseMock.state.selects.at(-1)).not.toContain("fulfilment_type");
  });

  it("uses type-only fallback without selling a pre-order as in-stock", async () => {
    supabaseMock.state.probeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    supabaseMock.state.contractProbeResponse = {
      data: null,
      error: { message: 'column "preorder_enabled" does not exist', code: "42703" },
    };
    supabaseMock.state.queue = [
      {
        data: [
          variantRow({ id: "preorder", fulfilment_type: "pre_order" }),
          variantRow({ id: "regular", fulfilment_type: "in_stock" }),
        ],
        error: null,
      },
    ];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result.state).toBe("ready");
    expect(result.products.map((product) => product.id)).toEqual(["regular"]);
    expect(supabaseMock.state.selects.at(-1)).toContain("fulfilment_type");
    expect(supabaseMock.state.selects.at(-1)).not.toContain("preorder_enabled");
  });
});

describe("sitemap fulfilment filtering", () => {
  const sitemapRow = (slug: string, overrides: Record<string, unknown> = {}) => ({
    slug,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    categories: { slug: "electronics", active: true },
    fulfilment_type: "in_stock",
    preorder_enabled: false,
    preorder_delivery_min_days: null,
    preorder_delivery_max_days: null,
    preorder_message: "",
    ...overrides,
  });

  it("keeps paused pre-orders identifiable and omits malformed configuration", async () => {
    supabaseMock.state.probeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    supabaseMock.state.contractProbeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    const rows = [
      sitemapRow("regular"),
      sitemapRow("preorder", {
        fulfilment_type: "pre_order",
        preorder_enabled: true,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
      }),
      sitemapRow("disabled-preorder", {
        fulfilment_type: "pre_order",
        preorder_enabled: false,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
      }),
      sitemapRow("malformed-preorder", {
        fulfilment_type: "pre_order",
        preorder_enabled: true,
        preorder_delivery_min_days: null,
        preorder_delivery_max_days: 25,
      }),
    ];
    supabaseMock.state.queue = [{ data: rows, error: null }];
    const { getSitemapProducts } = await freshProducts();
    const result = await getSitemapProducts();
    expect(result.map((entry) => entry.slug).sort()).toEqual([
      "disabled-preorder",
      "preorder",
      "regular",
    ]);
  });

  it("returns no product URLs when fulfilment schema state is unknown", async () => {
    supabaseMock.state.probeResponse = {
      data: null,
      error: { message: "permission denied", code: "42501" },
    };
    const { getSitemapProducts } = await freshProducts();
    await expect(getSitemapProducts()).resolves.toEqual([]);
    expect(supabaseMock.state.selects).toHaveLength(0);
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

describe("search result state and published-catalogue fallback", () => {
  it("uses the shared matcher when the old FTS vector misses a category-only product", async () => {
    supabaseMock.state.queue = [
      { data: [], error: null },
      {
        data: [
          variantRow({
            id: "p-category",
            slug: "wireless-audio-x7",
            name: "Wireless Audio X7",
            categories: { slug: "gaming", name: "Gaming", active: true },
            subcategories: { slug: "gaming-headsets", name: "Gaming Headsets", active: true },
            search_terms: [],
          }),
        ],
        error: null,
      },
    ];
    const { searchCatalogProductsWithState } = await freshProducts();
    const result = await searchCatalogProductsWithState("gaming-headsets");

    expect(result.state).toBe("ready");
    expect(result.products.map((product) => product.id)).toEqual(["p-category"]);
  });

  it("merges category-only matches even when FTS returns a partial result set", async () => {
    supabaseMock.state.queue = [
      { data: [variantRow({ id: "p-name", name: "Gaming Headset" })], error: null },
      {
        data: [
          variantRow({ id: "p-name", name: "Gaming Headset" }),
          variantRow({
            id: "p-category",
            name: "Wireless Audio X7",
            categories: { slug: "gaming", name: "Gaming", active: true },
            subcategories: { slug: "gaming-headsets", name: "Gaming Headsets", active: true },
            search_terms: [],
          }),
        ],
        error: null,
      },
    ];
    const { searchCatalogProductsWithState } = await freshProducts();
    const result = await searchCatalogProductsWithState("gaming headsets");

    expect(result.state).toBe("ready");
    expect(result.products.map((product) => product.id).sort()).toEqual(["p-category", "p-name"]);
  });

  it("falls back when FTS fails and reports an error only when both searches fail", async () => {
    supabaseMock.state.queue = [
      { data: null, error: { message: "search_document is missing", code: "42703" } },
      { data: [variantRow()], error: null },
    ];
    const { searchCatalogProductsWithState } = await freshProducts();
    const recovered = await searchCatalogProductsWithState("camera");
    expect(recovered.state).toBe("ready");
    expect(recovered.products).toHaveLength(1);

    supabaseMock.state.queue = [
      { data: null, error: { message: "search unavailable", code: "XX000" } },
      { data: null, error: { message: "catalog unavailable", code: "XX000" } },
    ];
    const { searchCatalogProductsWithState: searchAgain } = await freshProducts();
    const failed = await searchAgain("camera");
    expect(failed).toEqual({ state: "unavailable", products: [] });
  });

  it("does not turn an unknown-schema response without contract keys into in-stock products", async () => {
    supabaseMock.state.probeResponse = {
      data: null,
      error: { message: "permission denied", code: "42501" },
    };
    supabaseMock.state.queue = [{ data: [variantRow()], error: null }];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result).toEqual({ state: "unavailable", products: [] });
  });

  it("does not turn a type-only response without its type key into in-stock products", async () => {
    supabaseMock.state.probeResponse = { data: [supabaseMock.completeProbeRow], error: null };
    supabaseMock.state.contractProbeResponse = {
      data: null,
      error: { message: 'column "preorder_enabled" does not exist', code: "42703" },
    };
    supabaseMock.state.queue = [{ data: [variantRow()], error: null }];
    const { getCatalog } = await freshProducts();
    const result = await getCatalog();
    expect(result).toEqual({ state: "unavailable", products: [] });
  });

  it("does not map an explicitly inactive product into a result", async () => {
    supabaseMock.state.queue = [
      { data: [], error: null },
      { data: [variantRow({ active: false })], error: null },
    ];
    const { searchCatalogProductsWithState } = await freshProducts();
    const result = await searchCatalogProductsWithState("camera");
    expect(result).toEqual({ state: "empty", products: [] });
  });
});

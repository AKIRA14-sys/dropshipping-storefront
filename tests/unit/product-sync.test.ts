import { afterEach, describe, expect, it, vi } from "vitest";
import { mapProduct } from "@/lib/product-mapper";
import { kebabCaseCategorySlug } from "@/data/categories";

const supabaseMock = vi.hoisted(() => {
  interface MockResponse {
    data: unknown;
    error: { message?: string; code?: string } | null;
  }
  const state: { response: MockResponse } = {
    response: { data: null, error: null },
  };
  function chainable(response: MockResponse) {
    const chain: unknown = new Proxy(function () {} as object, {
      get(_target, prop) {
        if (prop === "then") {
          return (onFulfilled?: unknown, onRejected?: unknown) =>
            Promise.resolve(response).then(onFulfilled as never, onRejected as never);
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
      from: () => chainable(state.response),
      rpc: () => chainable(state.response),
    }),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => supabaseMock.makeClient(),
  isSupabaseConfigured: () => true,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

function freshProducts() {
  vi.resetModules();
  return import("@/lib/products");
}

function freshCategories() {
  vi.resetModules();
  return import("@/lib/categories");
}

function validRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "p-1",
    slug: "camera-pro",
    name: "Camera Pro",
    price_ngn: 150000,
    category_id: "cat-1",
    categories: { slug: "electronics", name: "Electronics", active: true },
    ...overrides,
  };
}

describe("mapProduct category metadata fallbacks", () => {
  it("keeps products whose category slug is not kebab-case and normalizes the slug", () => {
    const mapped = mapProduct(
      validRow({
        categories: { slug: "Home Living", name: "Home Living", active: true },
      }),
    );
    expect(mapped).not.toBeNull();
    expect(mapped?.category_slug).toBe("home-living");
    expect(mapped?.category_name).toBe("Home Living");
  });

  it("derives a display name when the category name is missing", () => {
    const mapped = mapProduct(
      validRow({
        categories: { slug: "home living", active: true },
      }),
    );
    expect(mapped).not.toBeNull();
    expect(mapped?.category_slug).toBe("home-living");
    expect(mapped?.category_name).toBe("Home Living");
  });

  it("keeps healthy kebab-case rows byte-identical", () => {
    const mapped = mapProduct(validRow());
    expect(mapped?.category_slug).toBe("electronics");
    expect(mapped?.category_name).toBe("Electronics");
    expect(mapped?.slug).toBe("camera-pro");
    expect(mapped?.name).toBe("Camera Pro");
  });
});

describe("pre-order product mapping", () => {
  const preOrderRow = validRow({
    fulfilment_type: "pre_order",
    preorder_enabled: true,
    preorder_delivery_min_days: 14,
    preorder_delivery_max_days: 25,
    preorder_message: "",
  });

  it("maps a valid product using only its per-product Admin switch", () => {
    const enabled = mapProduct(preOrderRow);
    expect(enabled?.fulfilment?.preorderEnabled).toBe(true);
    expect(enabled?.fulfilment?.minDeliveryDays).toBe(14);
  });

  it("keeps a paused pre-order identifiable but not purchasable", () => {
    const paused = mapProduct({ ...preOrderRow, preorder_enabled: false });
    expect(paused?.fulfilment?.fulfilmentType).toBe("pre_order");
    expect(paused?.fulfilment?.preorderEnabled).toBe(false);
  });

  it("drops malformed pre-order configuration", () => {
    expect(mapProduct({ ...preOrderRow, preorder_delivery_min_days: null })).toBeNull();
  });
});

describe("mapProduct drops are warned, never silent", () => {
  it("warns with the product id and reason for each true drop", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(
      mapProduct(validRow({ categories: { slug: "electronics", name: "Electronics", active: false } })),
    ).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/product p-1 \(camera-pro\) hidden: category is inactive/),
    );

    expect(mapProduct(validRow({ name: undefined }))).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/product p-1 \(camera-pro\) hidden: product slug or name is invalid/),
    );

    expect(mapProduct(validRow({ slug: undefined }))).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/product p-1 \(unknown\) hidden: product slug or name is invalid/),
    );

    expect(mapProduct(validRow({ categories: undefined }))).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/product p-1 \(camera-pro\) hidden: category relation missing/),
    );

    expect(mapProduct(validRow({ categories: { slug: "!!!", active: true } }))).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/product p-1 \(camera-pro\) hidden: category slug cannot be normalized/),
    );
  });
});

describe("mapRows reports dropped rows", () => {
  it("keeps valid rows and warns with a drop count", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { mapRows } = await freshProducts();

    const products = mapRows([validRow(), validRow({ id: "p-2", name: undefined })]);
    expect(products).toHaveLength(1);
    expect(products[0]?.id).toBe("p-1");
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/1 product row\(s\) hidden because they failed validation/),
    );
  });
});

describe("sub-catalog streams report query failures", () => {
  it("returns typed failures instead of silent empty lists", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    supabaseMock.state.response = { data: null, error: { message: "boom", code: "XX000" } };
    const productsApi = await freshProducts();

    expect(await productsApi.getFeaturedProducts(3)).toEqual({ products: [], error: true });
    expect(await productsApi.getNewArrivals(3)).toEqual({ products: [], error: true });
    expect(await productsApi.getOfferProducts(3)).toEqual({ products: [], error: true });
    expect(await productsApi.getRelatedProducts("cat-1", "p-1", 3)).toEqual({ products: [], error: true });
    expect(await productsApi.getBestSellers(3)).toEqual({ products: [], error: true });
    expect(await productsApi.getPromotions()).toEqual({ promotions: [], error: true });
    expect(await productsApi.searchCatalogProducts("camera")).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
  });

  it("returns error false when a stream is genuinely empty", async () => {
    supabaseMock.state.response = { data: [], error: null };
    const productsApi = await freshProducts();

    expect(await productsApi.getFeaturedProducts(3)).toEqual({ products: [], error: false });
    expect(await productsApi.getPromotions()).toEqual({ promotions: [], error: false });
    expect(await productsApi.searchCatalogProducts("camera")).toEqual([]);
    expect(await productsApi.getBestSellers(3)).toEqual({ products: [], error: false });
  });
});

describe("category lookups distinguish failure from absence", () => {
  it("reports query errors separately from genuinely missing categories", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    supabaseMock.state.response = { data: null, error: { message: "boom", code: "XX000" } };
    const failing = await freshCategories();
    expect(await failing.getCategoryBySlug("beauty")).toEqual({ category: undefined, error: true });
    expect(await failing.getCategories()).toEqual({ categories: [], error: true });
    expect(errorSpy).toHaveBeenCalled();

    supabaseMock.state.response = { data: [], error: null };
    const empty = await freshCategories();
    expect(await empty.getCategoryBySlug("beauty")).toEqual({ category: undefined, error: false });
    expect(await empty.getCategories()).toEqual({ categories: [], error: false });
  });

  it("normalizes imperfect category slugs for lookups", async () => {
    supabaseMock.state.response = {
      data: [
        {
          id: "c-1",
          slug: "Home Living",
          name: "Home Living",
          description: "",
          image_url: null,
          display_order: 1,
          subcategories: [],
        },
      ],
      error: null,
    };
    const categoriesApi = await freshCategories();
    const { category, error } = await categoriesApi.getCategoryBySlug("home living");
    expect(error).toBe(false);
    expect(category?.slug).toBe("home-living");
    expect(category?.name).toBe("Home Living");
  });
});

describe("kebabCaseCategorySlug", () => {
  it("normalizes realistic admin slugs and empties unusable input", () => {
    expect(kebabCaseCategorySlug("Home Living")).toBe("home-living");
    expect(kebabCaseCategorySlug("home_living")).toBe("home-living");
    expect(kebabCaseCategorySlug("Gadgets2026")).toBe("gadgets2026");
    expect(kebabCaseCategorySlug("  Sales & Deals  ")).toBe("sales-deals");
    expect(kebabCaseCategorySlug("electronics")).toBe("electronics");
    expect(kebabCaseCategorySlug("!!!")).toBe("");
  });
});

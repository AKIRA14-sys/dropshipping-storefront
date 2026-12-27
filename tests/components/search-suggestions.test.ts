import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/search/suggestions/route";
import type { Product } from "@/types/product";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  categoryResponse: { data: [] as unknown[], error: null as { message?: string } | null },
  categoryFailure: false,
}));

vi.mock("@/lib/products", () => ({
  searchCatalogProductsWithState: mocks.search,
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () =>
          mocks.categoryFailure
            ? Promise.reject(new Error("taxonomy unavailable"))
            : Promise.resolve(mocks.categoryResponse),
      };
      return chain;
    },
  }),
}));

const product: Product = {
  id: "product-headset",
  slug: "gaming-headset",
  name: "Gaming Headset",
  description: "A headset",
  brand: "NEXTVO",
  price_ngn: 25000,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: "cat-gaming",
  category_slug: "gaming",
  category_name: "Gaming",
  subcategory_id: "sub-headsets",
  subcategory_slug: "gaming-headsets",
  subcategory_name: "Gaming Headsets",
  image_url: null,
  images: [],
  variants: [],
  attributes: {},
  search_terms: [],
  featured: false,
  is_new_arrival: false,
  stock_quantity: 4,
  created_at: "2026-01-01T00:00:00.000Z",
};

afterEach(() => {
  vi.clearAllMocks();
  mocks.categoryResponse = { data: [], error: null };
  mocks.categoryFailure = false;
});

describe("search suggestions", () => {
  it("returns product and normalized taxonomy suggestions", async () => {
    mocks.search.mockResolvedValue({ state: "ready", products: [product] });
    mocks.categoryResponse = {
      data: [
        {
          slug: "gaming",
          name: "Gaming",
          description: "Consoles and gaming gear",
          subcategories: [{ slug: "gaming-headsets", name: "Gaming Headsets" }],
        },
      ],
      error: null,
    };

    const response = await GET(new Request("https://nextvo.shop/api/search/suggestions?q=gaming-headsets"));
    const payload = (await response.json()) as {
      suggestions: { label: string; href: string; kind: string }[];
    };

    expect(payload.suggestions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Gaming Headset", kind: "product" }),
        expect.objectContaining({ label: "Gaming", kind: "category" }),
        expect.objectContaining({ label: "Gaming Headsets", kind: "subcategory" }),
      ]),
    );
  });

  it("keeps taxonomy suggestions when the product search rejects", async () => {
    mocks.search.mockRejectedValue(new Error("search unavailable"));
    mocks.categoryResponse = {
      data: [
        {
          slug: "gaming",
          name: "Gaming",
          description: "Consoles and gaming gear",
          subcategories: [{ slug: "gaming-headsets", name: "Gaming Headsets" }],
        },
      ],
      error: null,
    };

    const response = await GET(new Request("https://nextvo.shop/api/search/suggestions?q=gaming"));
    const payload = (await response.json()) as { suggestions: { kind: string }[] };

    expect(response.status).toBe(200);
    expect(payload.suggestions.some((suggestion) => suggestion.kind === "category")).toBe(true);
  });

  it("keeps product suggestions when the taxonomy request rejects", async () => {
    mocks.search.mockResolvedValue({ state: "ready", products: [product] });
    mocks.categoryFailure = true;

    const response = await GET(new Request("https://nextvo.shop/api/search/suggestions?q=gaming"));
    const payload = (await response.json()) as { suggestions: { kind: string }[] };

    expect(response.status).toBe(200);
    expect(payload.suggestions.some((suggestion) => suggestion.kind === "product")).toBe(true);
  });
});

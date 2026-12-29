import { describe, expect, it } from "vitest";
import { searchCatalog } from "@/lib/ai-catalog-search";
import type { Product, ProductVariant } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

const preOrderFulfilment: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "",
};

function product(overrides: Partial<Product> & { id: string; name: string }): Product {
  return {
    slug: overrides.name.toLowerCase().replace(/\s+/g, "-"),
    description: "",
    brand: null,
    price_ngn: 10000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-1",
    category_slug: "electronics",
    category_name: "Electronics",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: null,
    image_url: null,
    images: [],
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 5,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

const variant = (id: string, options: Record<string, string>, price: number, stock = 3): ProductVariant => ({
  id,
  label: Object.values(options).join(" / "),
  sku: null,
  options,
  price_ngn: price,
  stock_quantity: stock,
});

const catalogue: Product[] = [
  product({
    id: "p1",
    name: "Wireless Gaming Mouse",
    brand: "Logi",
    price_ngn: 25000,
    category_slug: "gaming",
    category_name: "Gaming",
    attributes: { key_features: ["adjustable DPI", "rechargeable battery"] },
    created_at: "2026-03-01T00:00:00.000Z",
  }),
  product({
    id: "p2",
    name: "Gaming Headset Pro",
    price_ngn: 45000,
    category_slug: "gaming",
    category_name: "Gaming",
    description: "Comfortable headset for long gaming sessions with a wireless mouse-like dongle.",
    created_at: "2026-02-15T00:00:00.000Z",
  }),
  product({
    id: "p3",
    name: "Office Keyboard",
    price_ngn: 18000,
    category_slug: "office",
    category_name: "Office",
    brand: "Logi",
    created_at: "2026-01-01T00:00:00.000Z",
  }),
  product({
    id: "p4",
    name: "Canvas Sneakers",
    price_ngn: 30000,
    category_slug: "fashion",
    category_name: "Fashion",
    variants: [
      variant("v-blue-42", { colour: "Blue", size: "42" }, 30000, 0),
      variant("v-black-43", { colour: "Black", size: "43" }, 32000, 0),
    ],
    stock_quantity: 0,
  }),
  product({
    id: "p5",
    name: "Camera Pro X2",
    price_ngn: 150000,
    category_slug: "electronics",
    category_name: "Electronics",
    fulfilment: preOrderFulfilment,
    stock_quantity: 0,
    created_at: "2026-04-01T00:00:00.000Z",
  }),
  product({
    id: "p6",
    name: "Broken Listing",
    price_ngn: 9000,
    fulfilment: { ...preOrderFulfilment, preorderEnabled: false },
  }),
];

describe("full-catalogue search service (Part 4)", () => {
  it("searches multiple keywords with relevance ranking (name beats description)", () => {
    const result = searchCatalog(catalogue, { query: "gaming mouse", page: 1, pageSize: 10 });
    expect(result.hits.map((hit) => hit.product.id)).toEqual(["p1", "p2"]);
    expect(result.total).toBe(2);
    expect(result.hits[0]!.matchedTerms).toContain("mouse");
  });

  it("reports accurate totals with pagination and hasMore", () => {
    const page1 = searchCatalog(catalogue, { query: "logi", page: 1, pageSize: 1, sort: "price_asc" });
    expect(page1.total).toBe(2);
    expect(page1.hits).toHaveLength(1);
    expect(page1.hits[0]!.product.id).toBe("p3");
    expect(page1.hasMore).toBe(true);
    const page2 = searchCatalog(catalogue, { query: "logi", page: 2, pageSize: 1, sort: "price_asc" });
    expect(page2.hits[0]!.product.id).toBe("p1");
    expect(page2.hasMore).toBe(false);
  });

  it("deduplicates already-seen products for 'show more' requests", () => {
    const result = searchCatalog(catalogue, {
      query: "gaming",
      page: 1,
      pageSize: 10,
      excludeIds: ["p1"],
    });
    expect(result.hits.map((hit) => hit.product.id)).toEqual(["p2"]);
  });

  it("filters by category, price range and brand", () => {
    const result = searchCatalog(catalogue, {
      filters: { category: "gaming", minPriceNgn: 20000, maxPriceNgn: 50000 },
      page: 1,
      pageSize: 10,
    });
    expect(result.hits.map((hit) => hit.product.id)).toEqual(["p1", "p2"]);

    const brand = searchCatalog(catalogue, { filters: { brand: "logi" }, page: 1, pageSize: 10 });
    expect(brand.total).toBe(2);
  });

  it("filters by variant colours and sizes and counts variant-only matches", () => {
    const result = searchCatalog(catalogue, {
      filters: { colours: ["blue"] },
      page: 1,
      pageSize: 10,
    });
    expect(result.hits.map((hit) => hit.product.id)).toEqual(["p4"]);
  });

  it("applies availability rules: pre-order purchasable counts as available, blocked never recommended", () => {
    const available = searchCatalog(catalogue, {
      filters: { inStock: true },
      page: 1,
      pageSize: 10,
    });
    const ids = available.hits.map((hit) => hit.product.id);
    expect(ids).toContain("p5"); // valid pre-order is available for pre-order
    expect(ids).not.toContain("p4"); // zero-stock in-stock item
    expect(ids).not.toContain("p6"); // blocked pre-order is never recommended
    // Blocked pre-order items are excluded from every result, always
    const all = searchCatalog(catalogue, { query: "broken", page: 1, pageSize: 10 });
    expect(all.total).toBe(0);
  });

  it("sorts by price and recency", () => {
    const asc = searchCatalog(catalogue, {
      filters: { category: "gaming" },
      sort: "price_asc",
      page: 1,
      pageSize: 10,
    });
    expect(asc.hits.map((hit) => hit.product.id)).toEqual(["p1", "p2"]);
    const newest = searchCatalog(catalogue, { sort: "newest", page: 1, pageSize: 2 });
    expect(newest.hits[0]!.product.id).toBe("p5");
  });

  it("supports browse mode with an empty query (filters only)", () => {
    const result = searchCatalog(catalogue, {
      filters: { category: "electronics" },
      page: 1,
      pageSize: 10,
    });
    expect(result.total).toBe(1);
    expect(result.hits[0]!.product.id).toBe("p5");
  });
});

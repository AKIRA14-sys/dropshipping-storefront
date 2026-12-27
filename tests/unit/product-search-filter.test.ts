import { describe, expect, it } from "vitest";
import { filterAndSortProducts, type ProductFilters } from "@/hooks/useProducts";
import type { Product } from "@/types/product";

const filters: ProductFilters = {
  query: "",
  category: "all",
  subcategory: "",
  minPrice: 0,
  maxPrice: 100000,
  currencyCode: "NGN",
  saleOnly: false,
  availability: "all",
  brand: "",
  attributes: {},
  sortBy: "featured",
};

const product: Product = {
  id: "p1",
  slug: "wireless-audio-x7",
  name: "Wireless Audio X7",
  description: "Compact audio",
  brand: "NEXTVO",
  price_ngn: 10000,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: "c1",
  category_slug: "gaming",
  category_name: "Gaming",
  subcategory_id: "s1",
  subcategory_slug: "gaming-headsets",
  subcategory_name: "Gaming Headsets",
  image_url: null,
  images: [],
  variants: [
    {
      id: "v1",
      label: "Midnight Blue",
      sku: null,
      options: { colour: "Blue" },
      price_ngn: null,
      stock_quantity: 2,
    },
  ],
  attributes: {},
  search_terms: ["approved audio alias"],
  featured: false,
  is_new_arrival: false,
  stock_quantity: 2,
  created_at: "2026-01-01T00:00:00.000Z",
};

describe("catalogue filtering uses the shared search contract", () => {
  it.each(["gaming-headsets", "GAMING HEADSETS", "wireless-audio-x7", "approved audio alias", "Blue"])(
    "matches %s",
    (query) => {
      expect(filterAndSortProducts([product], { ...filters, query })).toEqual([product]);
    },
  );

  it("does not turn a category filter into a text-match requirement", () => {
    expect(filterAndSortProducts([product], { ...filters, query: "gaming", category: "gaming" })).toEqual([
      product,
    ]);
  });
});

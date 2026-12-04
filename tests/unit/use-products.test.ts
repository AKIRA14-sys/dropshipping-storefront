import { describe, expect, it } from "vitest";
import { filterAndSortProducts, type ProductFilters } from "@/hooks/useProducts";
import type { Product } from "@/types/product";

function baseFilters(overrides: Partial<ProductFilters> = {}): ProductFilters {
  return {
    query: "",
    category: "all",
    subcategory: "",
    minPrice: 0,
    maxPrice: 1_000_000,
    currencyCode: "NGN",
    saleOnly: false,
    availability: "all",
    brand: "",
    attributes: {},
    sortBy: "featured",
    ...overrides,
  };
}

function createProduct(overrides: Partial<Product>): Product {
  return {
    id: "prod-default",
    slug: "item",
    name: "Default Item",
    description: "",
    brand: "Acme",
    price_ngn: 10000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-1",
    category_slug: "electronics",
    category_name: "Electronics",
    subcategory_id: null,
    subcategory_slug: "speakers",
    subcategory_name: "Speakers",
    image_url: null,
    images: [],
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 10,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("filterAndSortProducts", () => {
  const laptop = createProduct({
    id: "1",
    name: "Workstation Pro 14",
    category_slug: "computers-laptops",
    subcategory_slug: "laptops",
    price_ngn: 850000,
    featured: true,
    attributes: {
      specifications: {
        memory: "16GB DDR5",
        display: "OLED 120Hz",
      },
    },
  });

  const sneaker = createProduct({
    id: "2",
    name: "Everyday Runner",
    category_slug: "fashion-clothing",
    subcategory_slug: "sneakers",
    price_ngn: 42000,
    compare_at_price_ngn: 55000,
    stock_quantity: 0,
    variants: [
      { id: "v1", label: "EU 42", sku: null, options: { size: "42" }, price_ngn: null, stock_quantity: 3 },
    ],
  });

  it("matches nested specification values and multi-word queries", () => {
    const bySpec = filterAndSortProducts([laptop, sneaker], baseFilters({ query: "16gb oled" }));
    expect(bySpec.map((p) => p.id)).toEqual(["1"]);
  });

  it("includes discounted variant products when saleOnly is enabled", () => {
    const onSale = filterAndSortProducts([laptop, sneaker], baseFilters({ saleOnly: true }));
    expect(onSale.map((p) => p.id)).toEqual(["2"]);
  });

  it("filters by extracted specification/variant attributes and sorts by price", () => {
    const bySize = filterAndSortProducts([laptop, sneaker], baseFilters({ attributes: { size: "42" } }));
    expect(bySize.map((p) => p.id)).toEqual(["2"]);

    const sortedLow = filterAndSortProducts([laptop, sneaker], baseFilters({ sortBy: "price-low" }));
    expect(sortedLow.map((p) => p.id)).toEqual(["2", "1"]);
  });
});

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORE_CATEGORIES } from "@/data/categories";
import { ShopBrowser } from "@/components/products/ProductFilters";
import type { Product } from "@/types/product";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/context/CartContext", () => ({
  useCart: () => ({
    addItem: vi.fn(),
    verification: "verified",
    itemCount: 0,
  }),
}));

vi.mock("@/context/WishlistContext", () => ({
  useWishlist: () => ({
    isSaved: () => false,
    toggle: vi.fn(),
    verification: "verified",
    count: 0,
  }),
}));

afterEach(() => {
  cleanup();
});

const products: Product[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "trail-sneakers",
    name: "Trail Sneakers",
    description: "Lightweight running shoes",
    brand: "Stride",
    price_ngn: 48000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-fashion",
    category_slug: "fashion-clothing",
    category_name: "Fashion & Clothing",
    subcategory_id: "sub-sneakers",
    subcategory_slug: "sneakers",
    subcategory_name: "Sneakers",
    image_url: null,
    images: [],
    variants: [],
    attributes: {
      short_description: "Long description text that should never appear as a filter dropdown.",
      specifications: { material: "Mesh" },
    },
    search_terms: [],
    featured: true,
    is_new_arrival: false,
    stock_quantity: 4,
    created_at: "2026-03-01T00:00:00.000Z",
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    slug: "classic-watch",
    name: "Classic Watch",
    description: "Minimalist wristwatch",
    brand: "Chrono",
    price_ngn: 65000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-fashion",
    category_slug: "fashion-clothing",
    category_name: "Fashion & Clothing",
    subcategory_id: "sub-watches",
    subcategory_slug: "watches",
    subcategory_name: "Watches",
    image_url: null,
    images: [],
    variants: [],
    attributes: {
      short_description: "Another long description paragraph.",
      specifications: { material: "Steel" },
    },
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 2,
    created_at: "2026-03-02T00:00:00.000Z",
  },
];

describe("ShopBrowser component", () => {
  it("deduplicates cross-department subcategory slugs and reacts to updated URL props", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { rerender } = render(
      <ShopBrowser
        products={products}
        categories={STORE_CATEGORIES}
        catalogState="ready"
        initialCategory="all"
      />,
    );

    // No React duplicate-key console errors (e.g., 'sportswear' across fashion and sports)
    expect(errorSpy).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option", { name: "Sportswear" })).toHaveLength(1);

    // Both products visible initially
    expect(screen.getByText("Trail Sneakers")).toBeTruthy();
    expect(screen.getByText("Classic Watch")).toBeTruthy();

    // Navigating via subcategory pill updates initialSubcategory prop on mounted ShopBrowser
    rerender(
      <ShopBrowser
        products={products}
        categories={STORE_CATEGORIES}
        catalogState="ready"
        initialCategory="fashion-clothing"
        initialSubcategory="watches"
      />,
    );

    expect(screen.queryByText("Trail Sneakers")).toBeNull();
    expect(screen.getByText("Classic Watch")).toBeTruthy();

    // Navigating via header search updates initialQuery prop on mounted ShopBrowser
    rerender(
      <ShopBrowser
        products={products}
        categories={STORE_CATEGORIES}
        catalogState="ready"
        initialCategory="all"
        initialSubcategory=""
        initialQuery="Trail"
      />,
    );

    expect(screen.getByText("Trail Sneakers")).toBeTruthy();
    expect(screen.queryByText("Classic Watch")).toBeNull();

    errorSpy.mockRestore();
  });
});

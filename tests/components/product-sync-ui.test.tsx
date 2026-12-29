import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CategoryPage from "@/app/categories/[slug]/page";
import { ShopBrowser } from "@/components/products/ProductFilters";
import type { Category } from "@/types/category";
import type { Product } from "@/types/product";

const uiMock = vi.hoisted(() => ({
  categories: { categories: [] as unknown[], error: true },
  catalog: { state: "ready" as string, products: [] as unknown[] },
  bestSellers: { products: [] as unknown[], error: false },
}));

vi.mock("@/lib/categories", () => ({
  getCategories: async () => uiMock.categories,
  getCategoryBySlug: async () => ({ category: undefined, error: uiMock.categories.error }),
  isValidCategorySlug: () => true,
}));

vi.mock("@/lib/products", () => ({
  getCatalog: async () => uiMock.catalog,
  getBestSellers: async () => uiMock.bestSellers,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/context/CartContext", () => ({
  useCart: () => ({ addItem: vi.fn(), verification: "verified", itemCount: 0 }),
}));

vi.mock("@/context/WishlistContext", () => ({
  useWishlist: () => ({ isSaved: () => false, toggle: vi.fn(), verification: "verified", count: 0 }),
}));

afterEach(() => {
  cleanup();
});

function fallbackProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-tote",
    slug: "everyday-carry-tote",
    name: "Everyday Carry Tote",
    description: "Roomy tote for daily errands",
    brand: "Carry Co",
    price_ngn: 45000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-home",
    category_slug: "home-living",
    category_name: "Home Living",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: null,
    image_url: "https://proj.supabase.co/storage/v1/object/public/product-images/tote.webp",
    card_image_url: null,
    images: [
      {
        id: "img-tote",
        image_url: "https://proj.supabase.co/storage/v1/object/public/product-images/tote.webp",
        alt_text: "Everyday Carry Tote",
        sort_order: 0,
      },
    ],
    variants: [],
    variant_options: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 8,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("category route failure handling", () => {
  it("renders the unavailable state instead of a 404 when the category query fails", async () => {
    uiMock.categories = { categories: [], error: true };
    const tree = await CategoryPage({
      params: Promise.resolve({ slug: "beauty" }),
      searchParams: Promise.resolve({}),
    });
    render(tree);
    expect(screen.getByText("We couldn't load products right now")).toBeTruthy();
  });

  it("still returns 404 when the category is genuinely absent", async () => {
    uiMock.categories = { categories: [], error: false };
    await expect(
      CategoryPage({
        params: Promise.resolve({ slug: "ghost-department" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("ShopBrowser fallback category listings", () => {
  it("lists a product whose category slug was normalized from an imperfect admin slug", () => {
    const category: Category = {
      id: "cat-home",
      slug: "home-living",
      name: "Home Living",
      description: "Browse this department.",
      image_url: null,
      icon_key: "grid",
      display_order: 1,
      subcategories: [],
    };
    render(
      <ShopBrowser
        products={[fallbackProduct()]}
        categories={[category]}
        catalogState="ready"
        initialCategory="home-living"
      />,
    );
    expect(screen.getByText("Everyday Carry Tote")).toBeTruthy();
    // Cards no longer repeat the category; the filter chip still shows it.
    expect(screen.getAllByText("Home Living").length).toBeGreaterThanOrEqual(1);
  });
});

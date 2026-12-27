import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CategoryPage from "@/app/categories/[slug]/page";
import type { Product } from "@/types/product";
import type { Category } from "@/types/category";

const mocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  getBestSellers: vi.fn(),
  getCategories: vi.fn(),
}));

vi.mock("@/lib/products", () => ({
  getCatalog: mocks.getCatalog,
  getBestSellers: mocks.getBestSellers,
}));
vi.mock("@/lib/categories", () => ({ getCategories: mocks.getCategories }));
vi.mock("@/components/categories/CategoryArtwork", () => ({ CategoryArtwork: () => null }));
vi.mock("@/components/products/ProductFilters", () => ({
  ShopBrowser: ({ products, catalogState }: { products: Product[]; catalogState?: string }) => (
    <div data-testid="category-browser">
      {catalogState}:{products.map((product) => product.name).join(",")}
    </div>
  ),
}));

const category: Category = {
  id: "cat-gaming",
  slug: "gaming",
  name: "Gaming",
  description: "Gaming products",
  image_url: null,
  display_order: 3,
  subcategories: [{ slug: "gaming-headsets", name: "Gaming Headsets" }],
};

const product: Product = {
  id: "product-headset",
  slug: "gaming-headset",
  name: "Gaming Headset",
  description: "A headset",
  brand: "NEXTVO",
  price_ngn: 25000,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: category.id!,
  category_slug: category.slug,
  category_name: category.name,
  subcategory_id: "sub-headsets",
  subcategory_slug: "gaming-headsets",
  subcategory_name: "Gaming Headsets",
  image_url: null,
  images: [],
  variants: [],
  attributes: {},
  search_terms: [],
  featured: true,
  is_new_arrival: false,
  stock_quantity: 4,
  created_at: "2026-01-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("category catalogue isolation", () => {
  it("loads only the selected department and keeps rows when best-seller enrichment fails", async () => {
    mocks.getCategories.mockResolvedValue({ categories: [category], error: false });
    mocks.getCatalog.mockResolvedValue({ state: "ready", products: [product] });
    mocks.getBestSellers.mockRejectedValue(new Error("best sellers unavailable"));

    render(
      await CategoryPage({
        params: Promise.resolve({ slug: "gaming" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(mocks.getCatalog).toHaveBeenCalledWith("gaming");
    expect(screen.getByTestId("category-browser").textContent).toContain("ready:Gaming Headset");
    expect(screen.queryByText(/couldn't load products right now/i)).toBeNull();
  });

  it("keeps a catalogue failure distinct from an empty best-seller stream", async () => {
    mocks.getCategories.mockResolvedValue({ categories: [category], error: false });
    mocks.getCatalog.mockResolvedValue({ state: "unavailable", products: [] });
    mocks.getBestSellers.mockResolvedValue({ products: [], error: false });

    render(
      await CategoryPage({
        params: Promise.resolve({ slug: "gaming" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(screen.getByTestId("category-browser").textContent).toContain("unavailable:");
  });
});

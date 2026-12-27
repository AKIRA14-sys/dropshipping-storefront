import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SearchPage from "@/app/search/page";
import type { Product } from "@/types/product";

const mocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  getBestSellers: vi.fn(),
  getCategories: vi.fn(),
  searchCatalogProductsWithState: vi.fn(),
}));

vi.mock("@/lib/products", () => ({
  getCatalog: mocks.getCatalog,
  getBestSellers: mocks.getBestSellers,
  searchCatalogProductsWithState: mocks.searchCatalogProductsWithState,
}));

vi.mock("@/lib/categories", () => ({ getCategories: mocks.getCategories }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/products/ProductGrid", () => ({
  ProductGrid: ({ products }: { products: Product[] }) => (
    <div>
      {products.map((product) => (
        <span key={product.id}>{product.name}</span>
      ))}
    </div>
  ),
}));

const product: Product = {
  id: "mouse-1",
  slug: "gaming-mouse",
  name: "Gaming Mouse",
  description: "A gaming mouse",
  brand: "NEXTVO",
  price_ngn: 12000,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: "gaming",
  category_slug: "gaming",
  category_name: "Gaming",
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
  stock_quantity: 3,
  created_at: "2026-01-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("search page result isolation", () => {
  it("shows successful search products when the full catalogue is unavailable", async () => {
    mocks.getCatalog.mockResolvedValue({ state: "unavailable", products: [] });
    mocks.getBestSellers.mockResolvedValue({ products: [], error: true });
    mocks.getCategories.mockResolvedValue({ categories: [], error: false });
    mocks.searchCatalogProductsWithState.mockResolvedValue({ state: "ready", products: [product] });

    render(await SearchPage({ searchParams: Promise.resolve({ q: "Gaming Mouse" }) }));

    expect(screen.getByText("Gaming Mouse")).toBeTruthy();
    expect(screen.queryByText(/we couldn't load products right now/i)).toBeNull();
  });

  it("does not turn a successful empty search into a catalogue error", async () => {
    mocks.getCatalog.mockResolvedValue({ state: "unavailable", products: [] });
    mocks.getBestSellers.mockResolvedValue({ products: [], error: false });
    mocks.getCategories.mockResolvedValue({ categories: [], error: false });
    mocks.searchCatalogProductsWithState.mockResolvedValue({ state: "empty", products: [] });

    render(await SearchPage({ searchParams: Promise.resolve({ q: "nothing-here" }) }));

    expect(screen.getByText(/no products match these filters/i)).toBeTruthy();
    expect(screen.queryByText(/we couldn't load products right now/i)).toBeNull();
  });

  it("shows a retryable search error when the search request itself fails", async () => {
    mocks.getCatalog.mockResolvedValue({ state: "ready", products: [product] });
    mocks.getBestSellers.mockResolvedValue({ products: [], error: false });
    mocks.getCategories.mockResolvedValue({ categories: [], error: false });
    mocks.searchCatalogProductsWithState.mockResolvedValue({ state: "unavailable", products: [] });

    render(await SearchPage({ searchParams: Promise.resolve({ q: "Gaming Mouse" }) }));

    expect(screen.getByText(/couldn't load search results/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });
});

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import HomePage from "@/app/page";
import { DEFAULT_PROMO_RUNTIME, DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import type { Product } from "@/types/product";

const mocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  getCategories: vi.fn(),
  getPromotions: vi.fn(),
  getFeaturedProducts: vi.fn(),
  getBestSellers: vi.fn(),
  getNewArrivals: vi.fn(),
  getProblemSolvingFinds: vi.fn(),
  getStoreSettings: vi.fn(),
  getStoreReviews: vi.fn(),
  getPromoRuntimeState: vi.fn(),
}));

vi.mock("@/lib/products", () => ({
  getCatalog: mocks.getCatalog,
  getFeaturedProducts: mocks.getFeaturedProducts,
  getBestSellers: mocks.getBestSellers,
  getNewArrivals: mocks.getNewArrivals,
  getPromotions: mocks.getPromotions,
  getProblemSolvingFinds: mocks.getProblemSolvingFinds,
}));
vi.mock("@/lib/categories", () => ({ getCategories: mocks.getCategories }));
vi.mock("@/lib/store-settings-server", () => ({
  getStoreSettings: mocks.getStoreSettings,
  getStoreReviews: mocks.getStoreReviews,
  getPromoRuntimeState: mocks.getPromoRuntimeState,
}));
vi.mock("@/components/layout/ScrollReveal", () => ({
  ScrollReveal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/home/Hero", () => ({
  Hero: ({ products, spotlightState }: { products: Product[]; spotlightState?: string }) => (
    <div data-testid="hero">
      {spotlightState ?? "no-state"}:{products.map((product) => product.name).join(",")}
    </div>
  ),
}));
vi.mock("@/components/home/FeaturedProducts", () => ({
  FeaturedProducts: ({ products, state }: { products: Product[]; state?: string }) => (
    <div data-testid="featured">
      {state ?? "no-state"}:{products.map((product) => product.name).join(",")}
    </div>
  ),
}));
vi.mock("@/components/home/ProductCollectionSection", () => ({
  ProductCollectionSection: ({
    title,
    products,
    state,
  }: {
    title: string;
    products: Product[];
    state?: string;
  }) => (
    <div>
      {title}:{state ?? "no-state"}:{products.map((product) => product.name).join(",")}
    </div>
  ),
}));
vi.mock("@/components/home/FirstOrdersBanner", () => ({ FirstOrdersBanner: () => null }));
vi.mock("@/components/home/Categories", () => ({ Categories: () => null }));
vi.mock("@/components/home/Promotions", () => ({ Promotions: () => null }));
vi.mock("@/components/home/DepartmentSpotlight", () => ({ DepartmentSpotlight: () => null }));
vi.mock("@/components/home/IbadanTrustSection", () => ({ IbadanTrustSection: () => null }));
vi.mock("@/components/home/HonestReviewsSection", () => ({ HonestReviewsSection: () => null }));

const product: Product = {
  id: "p1",
  slug: "best-seller",
  name: "Best Seller Product",
  description: "",
  brand: null,
  price_ngn: 1000,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: "c1",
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
  stock_quantity: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  paid_units_sold: 4,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("homepage stream isolation", () => {
  it("keeps unrelated sections renderable when featured products reject", async () => {
    mocks.getCatalog.mockResolvedValue({ state: "unavailable", products: [] });
    mocks.getCategories.mockResolvedValue({ categories: [], error: false });
    mocks.getPromotions.mockResolvedValue({ promotions: [], error: true });
    mocks.getFeaturedProducts.mockRejectedValue(new Error("featured unavailable"));
    mocks.getBestSellers.mockResolvedValue({ products: [product], error: false });
    mocks.getNewArrivals.mockResolvedValue({ products: [], error: false });
    mocks.getProblemSolvingFinds.mockResolvedValue({ products: [], error: false });
    mocks.getStoreSettings.mockResolvedValue(DEFAULT_STORE_SETTINGS);
    mocks.getStoreReviews.mockResolvedValue([]);
    mocks.getPromoRuntimeState.mockResolvedValue(DEFAULT_PROMO_RUNTIME);

    render(await HomePage());

    expect(screen.getByTestId("featured").textContent).toContain("unavailable");
    expect(screen.getByText(/Best sellers:.*Best Seller Product/)).toBeTruthy();
    expect(screen.getByTestId("hero").textContent).toContain("Best Seller Product");
  });
});

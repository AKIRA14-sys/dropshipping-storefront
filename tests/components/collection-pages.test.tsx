import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import NewArrivalsPage from "@/app/new-arrivals/page";
import OffersPage from "@/app/offers/page";
import type { Product } from "@/types/product";

const mocks = vi.hoisted(() => ({
  getCatalogState: vi.fn(),
  getNewArrivals: vi.fn(),
  getOfferProducts: vi.fn(),
  getPromotions: vi.fn(),
}));

vi.mock("@/lib/products", () => ({
  getCatalogState: mocks.getCatalogState,
  getNewArrivals: mocks.getNewArrivals,
  getOfferProducts: mocks.getOfferProducts,
  getPromotions: mocks.getPromotions,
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
vi.mock("@/components/home/Promotions", () => ({
  Promotions: ({ error }: { error?: boolean }) => (error ? <div>Promotions unavailable</div> : null),
}));

const product: Product = {
  id: "p1",
  slug: "new-product",
  name: "Verified New Product",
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
  is_new_arrival: true,
  stock_quantity: 1,
  created_at: "2026-01-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("collection page independent states", () => {
  it("renders successful new arrivals when the catalogue status probe fails", async () => {
    mocks.getCatalogState.mockResolvedValue("unavailable");
    mocks.getNewArrivals.mockResolvedValue({ products: [product], error: false });
    render(await NewArrivalsPage());
    expect(screen.getByText("Verified New Product")).toBeTruthy();
  });

  it("renders successful offers when the catalogue status probe fails", async () => {
    mocks.getCatalogState.mockResolvedValue("unavailable");
    mocks.getOfferProducts.mockResolvedValue({ products: [product], error: false });
    mocks.getPromotions.mockResolvedValue({ promotions: [], error: false });
    render(await OffersPage());
    expect(screen.getByText("Verified New Product")).toBeTruthy();
  });

  it("keeps a rejected new-arrivals request retryable instead of failing the page", async () => {
    mocks.getNewArrivals.mockRejectedValue(new Error("arrivals unavailable"));
    render(await NewArrivalsPage());
    expect(screen.getByText(/couldn't load products right now/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("keeps successful offers when the promotions stream rejects", async () => {
    mocks.getOfferProducts.mockResolvedValue({ products: [product], error: false });
    mocks.getPromotions.mockRejectedValue(new Error("promotions unavailable"));
    render(await OffersPage());
    expect(screen.getByText("Verified New Product")).toBeTruthy();
    expect(screen.getByText("Promotions unavailable")).toBeTruthy();
  });
});

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeaturedProducts } from "@/components/home/FeaturedProducts";
import { ProductCollectionSection } from "@/components/home/ProductCollectionSection";
import { Hero } from "@/components/home/Hero";
import { Promotions } from "@/components/home/Promotions";
import { DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import type { Product } from "@/types/product";

vi.mock("@/components/products/ProductGrid", () => ({
  ProductGrid: ({ products }: { products: Product[] }) => (
    <div>
      {products.map((product) => (
        <span key={product.id}>{product.name}</span>
      ))}
    </div>
  ),
}));
vi.mock("@/components/home/HomeProductCarousel", () => ({
  HomeProductCarousel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const product: Product = {
  id: "p1",
  slug: "featured-product",
  name: "Featured Product",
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
  featured: true,
  is_new_arrival: false,
  stock_quantity: 1,
  created_at: "2026-01-01T00:00:00.000Z",
};

afterEach(cleanup);

describe("homepage product section states", () => {
  it("shows an error only in the featured section when it has no verified products", () => {
    render(<FeaturedProducts products={[]} state="unavailable" />);
    expect(screen.getByText(/we couldn't load products right now/i)).toBeTruthy();
  });

  it("renders verified products even if a secondary stream reports an error", () => {
    render(<FeaturedProducts products={[product]} state="unavailable" />);
    expect(screen.getByText("Featured Product")).toBeTruthy();
  });

  it("isolates collection errors from other homepage content", () => {
    render(
      <ProductCollectionSection
        title="New arrivals"
        eyebrow="JUST IN"
        products={[]}
        href="/new-arrivals"
        linkLabel="View arrivals"
        state="unavailable"
      />,
    );
    expect(screen.getByText("New arrivals")).toBeTruthy();
    expect(screen.getByText(/we couldn't load products right now/i)).toBeTruthy();
  });

  it("shows a retryable promotions error without inventing an empty promotion", () => {
    render(<Promotions promotions={[]} error />);
    expect(screen.getByText(/couldn't load promotions right now/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("uses the spotlight stream state instead of the full catalogue state", () => {
    render(
      <Hero
        products={[]}
        categories={[]}
        catalogState="ready"
        spotlightState="unavailable"
        spotlightLabel="FEATURED PICKS"
        settings={DEFAULT_STORE_SETTINGS}
      />,
    );
    expect(screen.getByText(/we couldn't load products right now/i)).toBeTruthy();
  });
});

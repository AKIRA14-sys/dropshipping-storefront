import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchResults } from "@/components/products/SearchResults";
import type { Product } from "@/types/product";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/components/products/ProductGrid", () => ({
  ProductGrid: ({ products }: { products: Product[] }) => (
    <div data-testid="product-grid">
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
  subcategory_id: "mice",
  subcategory_slug: "gaming-keyboards-mice",
  subcategory_name: "Gaming Keyboards & Mice",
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SearchResults independent request states", () => {
  it("renders successful search products even when the separate catalogue is unavailable", () => {
    render(
      <SearchResults
        initialQuery="Gaming Mouse"
        initialProducts={[product]}
        initialStatus="success"
        categories={[]}
        catalogState="unavailable"
      />,
    );

    expect(screen.getByText("Gaming Mouse")).toBeTruthy();
    expect(screen.queryByText(/we couldn't load products right now/i)).toBeNull();
  });

  it("shows a genuine search error and retries through the search endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ products: [product] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <SearchResults
        initialQuery="Gaming Mouse"
        initialProducts={[]}
        initialStatus="error"
        categories={[]}
      />,
    );

    expect(screen.getByText(/couldn't load search results/i)).toBeTruthy();
    expect(screen.queryByText(/no products match these filters/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    expect(await screen.findByText("Gaming Mouse")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/search?q=Gaming%20Mouse",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("forwards the initial subcategory into the results browser", () => {
    render(
      <SearchResults
        initialQuery="Gaming"
        initialProducts={[product]}
        initialStatus="success"
        categories={[
          {
            slug: "gaming",
            name: "Gaming",
            description: "Gaming products",
            image_url: null,
            display_order: 3,
            subcategories: [{ slug: "gaming-headsets", name: "Gaming Headsets" }],
          },
        ]}
        initialCategory="gaming"
        initialSubcategory="gaming-headsets"
      />,
    );

    expect((screen.getByLabelText("Subcategory") as HTMLSelectElement).value).toBe("gaming-headsets");
  });

  it("keeps a successful empty result distinct from an error", () => {
    render(
      <SearchResults
        initialQuery="not-a-product"
        initialProducts={[]}
        initialStatus="success"
        categories={[]}
      />,
    );

    expect(screen.getByText(/no products match these filters/i)).toBeTruthy();
    expect(screen.queryByText(/couldn't load search results/i)).toBeNull();
  });

  it("loads a newly submitted query and updates the result state", async () => {
    let resolveFetch: ((value: unknown) => void) | undefined;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <SearchResults
        initialQuery="Gaming Mouse"
        initialProducts={[product]}
        initialStatus="success"
        categories={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "headset" } });
    fireEvent.submit(screen.getByRole("search"));
    expect(screen.getByText(/loading search results/i)).toBeTruthy();

    resolveFetch?.({ ok: true, json: async () => ({ products: [] }) });
    await waitFor(() => expect(screen.getByText(/no products match these filters/i)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith("/api/search?q=headset", expect.any(Object));
  });
});

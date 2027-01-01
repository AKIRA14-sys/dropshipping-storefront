import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProductGallery } from "@/components/products/ProductGallery";
import type { Product } from "@/types/product";

const SUPABASE = "https://proj.supabase.co";
const storage = (path: string) => `${SUPABASE}/storage/v1/object/public/${path}`;

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "p-9",
    slug: "gadget",
    name: "Gadget",
    description: "",
    brand: null,
    price_ngn: 20000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "c",
    category_slug: "electronics",
    category_name: "Electronics",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: null,
    image_url: storage("p/a.jpg"),
    card_image_url: null,
    images: [{ id: "i1", image_url: storage("p/a.jpg"), alt_text: "Front", sort_order: 0 }],
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 3,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(cleanup);

describe("product gallery demonstration video", () => {
  it("10. an approved video appears as a thumbnail, is not autoplayed, and plays only on request", () => {
    const { container } = render(
      <ProductGallery
        product={product({
          product_video_url: storage("v/demo.mp4"),
          product_video_poster_url: storage("v/poster.jpg"),
          product_video_title: "Watch it fold",
        })}
      />,
    );
    const thumb = screen.getByRole("button", { name: "Play product demonstration video" });
    expect(thumb).not.toBeNull();
    expect(container.querySelector("video")).toBeNull();

    fireEvent.click(thumb);
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("preload")).toBe("none");
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(video?.hasAttribute("muted")).toBe(false);
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.getAttribute("aria-label")).toBe("Watch it fold");
    const source = container.querySelector("video source");
    expect(source?.getAttribute("type")).toBe("video/mp4");

    fireEvent.click(screen.getByRole("button", { name: "Back to photos" }));
    expect(container.querySelector("video")).toBeNull();
  });

  it("11. a product without a video renders photos only and no video thumbnail", () => {
    const { container } = render(<ProductGallery product={product()} />);
    expect(screen.queryByRole("button", { name: "Play product demonstration video" })).toBeNull();
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getAllByRole("img", { name: "Front" }).length).toBeGreaterThan(0);
  });

  it("11. a video-only product shows the video by default instead of the empty-photo state", () => {
    const { container } = render(
      <ProductGallery
        product={product({ images: [], image_url: null, product_video_url: storage("v/only.webm") })}
      />,
    );
    expect(container.querySelector("video source")?.getAttribute("type")).toBe("video/webm");
    expect(screen.queryByText("Product image coming soon")).toBeNull();
  });

  it("11. a video with an unsupported extension is never offered", () => {
    render(<ProductGallery product={product({ product_video_url: storage("v/demo.mov") })} />);
    expect(screen.queryByRole("button", { name: "Play product demonstration video" })).toBeNull();
  });
});

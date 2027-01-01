import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProductCard } from "@/components/products/ProductCard";
import type { Product } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

const preOrder: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "Ordered after payment.",
};

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "p-1",
    slug: "gadget",
    name: "Gadget",
    description: "",
    brand: null,
    price_ngn: 20000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "c-1",
    category_slug: "electronics",
    category_name: "Electronics & Gadgets",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: "Portable Appliances",
    image_url: "https://example.com/gadget.jpg",
    images: [],
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 5,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function badgeTexts(container: HTMLElement) {
  return {
    problemSolving: container.querySelector(".product-card-badge--problem-solving")?.textContent ?? null,
    preorder: container.querySelector(".product-card-badge--preorder")?.textContent ?? null,
    status: container.querySelector(".product-card-status")?.textContent ?? null,
  };
}

afterEach(cleanup);

describe("ProductCard corner badges", () => {
  it("1. a normal product shows no classification or pre-order badge", () => {
    const { container } = render(<ProductCard product={product()} />);
    expect(badgeTexts(container)).toEqual({ problemSolving: null, preorder: null, status: null });
  });

  it("2. a Problem-Solving product shows the left Problem-Solving badge and nothing on the right", () => {
    const { container } = render(<ProductCard product={product({ is_problem_solving: true })} />);
    expect(badgeTexts(container).problemSolving).toBe("Problem-Solving");
    expect(badgeTexts(container).preorder).toBeNull();
  });

  it("3. a purchasable pre-order product shows the right Pre-order badge only", () => {
    const { container } = render(
      <ProductCard product={product({ fulfilment: preOrder, stock_quantity: 0 })} />,
    );
    expect(badgeTexts(container).preorder).toBe("Pre-order");
    expect(badgeTexts(container).problemSolving).toBeNull();
    // A pre-order product must not also show an out-of-stock label.
    expect(badgeTexts(container).status).toBeNull();
  });

  it("4. a product that is both Problem-Solving and pre-order shows both badges, side by side", () => {
    const { container } = render(
      <ProductCard
        product={product({ is_problem_solving: true, fulfilment: preOrder, stock_quantity: 0 })}
      />,
    );
    expect(badgeTexts(container).problemSolving).toBe("Problem-Solving");
    expect(badgeTexts(container).preorder).toBe("Pre-order");
    const wrap = container.querySelector(".product-image-wrap");
    expect(wrap?.querySelector(".product-card-badge--problem-solving")).not.toBeNull();
    expect(wrap?.querySelector(".product-card-badge--preorder")).not.toBeNull();
  });

  it("5. a paused pre-order shows no purchasable Pre-order badge and a Paused status instead", () => {
    const { container } = render(
      <ProductCard product={product({ fulfilment: { ...preOrder, preorderEnabled: false } })} />,
    );
    expect(badgeTexts(container).preorder).toBeNull();
    expect(badgeTexts(container).status).toBe("Paused");
  });

  it("keeps sale, new-arrival and out-of-stock status labels in the bottom-left slot", () => {
    const sale = render(
      <ProductCard product={product({ compare_at_price_ngn: 30000, is_problem_solving: true })} />,
    );
    expect(badgeTexts(sale.container).status).toBe("-33%");
    expect(badgeTexts(sale.container).problemSolving).toBe("Problem-Solving");
    sale.unmount();

    const fresh = render(<ProductCard product={product({ is_new_arrival: true })} />);
    expect(badgeTexts(fresh.container).status).toBe("New");
    fresh.unmount();

    const soldOut = render(<ProductCard product={product({ stock_quantity: 0 })} />);
    expect(badgeTexts(soldOut.container).status).toBe("Out of stock");
  });

  it("6. a legacy product without classification fields still renders with no badges and its name", () => {
    const legacy = product() as Partial<Product>;
    delete legacy.is_problem_solving;
    delete legacy.problem_solving_subcategory_slug;
    const { container } = render(<ProductCard product={legacy as Product} />);
    expect(screen.getByText("Gadget")).not.toBeNull();
    expect(badgeTexts(container).problemSolving).toBeNull();
  });
});

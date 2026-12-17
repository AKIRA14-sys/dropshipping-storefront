import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AddToCartButton } from "@/components/products/AddToCartButton";
import type { Product, ProductVariant } from "@/types/product";

const cartMock = vi.hoisted(() => ({
  addItem: vi.fn(),
  verification: "verified" as string,
}));

vi.mock("@/context/CartContext", () => ({
  useCart: () => ({
    addItem: cartMock.addItem,
    verification: cartMock.verification,
  }),
}));

function createProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    slug: "camera-pro",
    name: "Camera Pro",
    description: "",
    brand: null,
    price_ngn: 150000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-1",
    category_slug: "electronics",
    category_name: "Electronics",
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
    stock_quantity: 5,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

const noOptionsVariant: ProductVariant = {
  id: "legacy-no-options",
  label: "No Options",
  sku: null,
  options: {},
  price_ngn: 150000,
  stock_quantity: 5,
};

beforeEach(() => {
  cartMock.addItem.mockReset();
  cartMock.verification = "verified";
});

describe("AddToCartButton variant-data purchase safety", () => {
  it("blocks the add and explains itself when variant availability cannot be verified", () => {
    render(
      <AddToCartButton product={createProduct({ variantsUnverified: true, variants: [noOptionsVariant] })} />,
    );
    const control = screen.getByRole("button", { name: /options can.?t be verified/i });
    expect((control as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/colour\/size options right now/i)).not.toBeNull();
    fireEvent.click(control);
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });

  it("preserves the normal add path for verified products without options", async () => {
    cartMock.addItem.mockResolvedValue({
      canAdd: true,
      lines: [],
      message: "",
      source: "db",
    });
    render(
      <AddToCartButton
        product={createProduct({ variants: [noOptionsVariant] })}
        selectedVariant={noOptionsVariant}
      />,
    );
    const control = screen.getByRole("button", { name: /add to bag/i });
    expect((control as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(control);
    expect(cartMock.addItem).toHaveBeenCalledTimes(1);
  });
});

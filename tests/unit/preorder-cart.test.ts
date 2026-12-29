import { describe, expect, it } from "vitest";
import { lineAvailableStock, materializeCartLines } from "@/lib/cart-utils";
import type { Product } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

const preOrderFulfilment: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "",
};

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "camera-pro",
    name: "Camera Pro X2",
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

const row = {
  productId: "11111111-1111-4111-8111-111111111111",
  variantId: null,
  quantity: 2,
};

describe("mixed-cart fulfilment handling", () => {
  it("keeps a valid pre-order line even when physical stock is zero", () => {
    const result = materializeCartLines(
      [row],
      [product({ fulfilment: preOrderFulfilment, stock_quantity: 0 })],
    );
    expect(result.removedCount).toBe(0);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]?.quantity).toBe(2);
  });

  it("caps pre-order quantities at 20 like every other line", () => {
    const result = materializeCartLines(
      [{ ...row, quantity: 20 }],
      [product({ fulfilment: preOrderFulfilment, stock_quantity: 0 })],
    );
    expect(result.lines[0]?.quantity).toBe(20);
  });

  it("removes disabled or invalid pre-order lines after a fresh fetch", () => {
    const result = materializeCartLines(
      [row],
      [
        product({
          fulfilment: { ...preOrderFulfilment, preorderEnabled: false },
          stock_quantity: 0,
        }),
      ],
    );
    expect(result.lines).toHaveLength(0);
    expect(result.removedCount).toBe(1);
  });

  it("removes pre-order lines with invalid estimates after a fresh fetch", () => {
    for (const fulfilment of [
      { ...preOrderFulfilment, minDeliveryDays: null },
      { ...preOrderFulfilment, minDeliveryDays: 30, maxDeliveryDays: 10 },
    ]) {
      const result = materializeCartLines(
        [row],
        [product({ fulfilment, stock_quantity: 0 })],
      );
      expect(result.lines).toHaveLength(0);
      expect(result.removedCount).toBe(1);
    }
  });

  it("keeps legacy stock semantics for in-stock products", () => {
    const result = materializeCartLines([row], [product({ stock_quantity: 0 })]);
    expect(result.lines).toHaveLength(0);
    expect(result.removedCount).toBe(1);
  });

  it("reports available stock for pre-order lines as the 20-unit cap", () => {
    const [line] = materializeCartLines(
      [row],
      [product({ fulfilment: preOrderFulfilment, stock_quantity: 0 })],
    ).lines;
    expect(line).toBeDefined();
    expect(lineAvailableStock(line!)).toBe(20);
  });

  it("preserves pre-order state through a mixed-cart materialization", () => {
    const other = product({ id: "33333333-3333-4333-8333-333333333333", stock_quantity: 4 });
    const result = materializeCartLines(
      [row, { ...row, productId: other.id, quantity: 1 }],
      [product({ fulfilment: preOrderFulfilment, stock_quantity: 0 }), other],
    );
    expect(result.lines).toHaveLength(2);
    expect(result.lines.find((line) => line.product.id === row.productId)?.product.fulfilment).toEqual(
      preOrderFulfilment,
    );
  });
});

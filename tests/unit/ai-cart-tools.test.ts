import { describe, expect, it } from "vitest";
import {
  parseCartIntent,
  executeCartTool,
  isBlockedCheckoutIntent,
  ALLOWED_CART_TOOLS,
} from "@/lib/ai-cart-tools";
import type { Product, ProductVariant } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

const variant: ProductVariant = {
  id: "v-blue-42",
  label: "Blue / 42",
  sku: null,
  options: { colour: "Blue", size: "42" },
  price_ngn: 30000,
  stock_quantity: 3,
};

const variantBlack: ProductVariant = {
  ...variant,
  id: "v-black-43",
  label: "Black / 43",
  options: { colour: "Black", size: "43" },
};

function sneaker(): Product {
  return {
    id: "prod-1",
    slug: "canvas-sneakers",
    name: "Canvas Sneakers",
    description: "",
    brand: null,
    price_ngn: 30000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-1",
    category_slug: "fashion",
    category_name: "Fashion",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: null,
    image_url: null,
    images: [],
    variants: [variant, variantBlack],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 0,
    created_at: "2026-02-01T00:00:00.000Z",
  };
}

describe("NEZUKO cart tools (Part 7) — never checkout or payments", () => {
  it("only exposes cart tools; checkout/payment tools do not exist", () => {
    expect(ALLOWED_CART_TOOLS).toEqual([
      "add_to_cart",
      "remove_from_cart",
      "update_cart_item",
      "summarise_cart",
    ]);
    for (const tool of ["checkout", "place_order", "pay", "paystack", "purchase"]) {
      expect(ALLOWED_CART_TOOLS).not.toContain(tool);
      const result = executeCartTool({ tool } as never, [sneaker()], []);
      expect(result.status).toBe("rejected");
      expect(result.message.toLowerCase()).toContain("checkout");
    }
  });

  it("parses natural cart requests including variant and quantity", () => {
    expect(parseCartIntent("add the blue one to my cart")).toMatchObject({
      tool: "add_to_cart",
      variantOptions: { colour: "Blue" },
    });
    expect(parseCartIntent("add two")).toMatchObject({ tool: "add_to_cart", quantity: 2 });
    expect(parseCartIntent("remove the sneakers from my cart")).toMatchObject({
      tool: "remove_from_cart",
    });
    expect(parseCartIntent("change it to 2")).toMatchObject({ tool: "update_cart_item", quantity: 2 });
    expect(parseCartIntent("what is in my cart")).toMatchObject({ tool: "summarise_cart" });
    expect(parseCartIntent("how much is delivery to Lagos")).toBeNull();
  });

  it("requires a variant decision when options are missing and a variant matches partially", () => {
    const result = executeCartTool(
      { tool: "add_to_cart", productQuery: "canvas sneakers", quantity: 1 },
      [sneaker()],
      [],
    );
    expect(result.status).toBe("variant_required");
    expect(result.message.toLowerCase()).toContain("size");
  });

  it("prepares a server-verified add with the real variant and price, needing customer confirmation", () => {
    const result = executeCartTool(
      {
        tool: "add_to_cart",
        productQuery: "canvas sneakers",
        variantOptions: { colour: "Blue", size: "42" },
        quantity: 2,
      },
      [sneaker()],
      [],
    );
    expect(result.status).toBe("confirmation_required");
    expect(result.action).toMatchObject({
      type: "add",
      productId: "prod-1",
      variantId: "v-blue-42",
      quantity: 2,
    });
    expect(result.message).toContain("30,000");
  });

  it("summarises the real storefront cart with server-recomputed prices", () => {
    const summary = executeCartTool(
      {
        tool: "summarise_cart",
        cartItems: [
          { productId: "prod-1", variantId: "v-blue-42", quantity: 2 },
          { productId: "prod-1", variantId: "v-black-43", quantity: 1 },
        ],
      },
      [sneaker()],
      [],
    );
    expect(summary.status).toBe("summary");
    expect(summary.message).toContain("3"); // 3 items total
    expect(summary.message).toContain("90,000"); // 2×30,000 + 1×30,000, recomputed
    expect(summary.message.toLowerCase()).toContain("checkout");
  });

  it("hard-blocks checkout and payment language with a customer-facing refusal", () => {
    expect(isBlockedCheckoutIntent("please checkout for me")).toBe(true);
    expect(isBlockedCheckoutIntent("pay with paystack")).toBe(true);
    expect(isBlockedCheckoutIntent("place my order now")).toBe(true);
    expect(isBlockedCheckoutIntent("buy it now")).toBe(true);
    expect(isBlockedCheckoutIntent("how do I check out")).toBe(true);
    expect(isBlockedCheckoutIntent("what is the price")).toBe(false);
  });

  it("requires every option for a zero-stock pre-order but allows a complete valid choice", () => {
    const preorder: PreorderInfo = {
      fulfilmentType: "pre_order",
      preorderEnabled: true,
      minDeliveryDays: 14,
      maxDeliveryDays: 25,
      preorderMessage: "",
    };
    const product = sneaker();
    product.fulfilment = preorder;
    product.variants = product.variants.map((item) => ({ ...item, stock_quantity: 0 }));
    const partial = executeCartTool(
      {
        tool: "add_to_cart",
        productQuery: "canvas sneakers",
        variantOptions: { colour: "Blue" },
      },
      [product],
      [],
    );
    expect(partial.status).toBe("variant_required");
    expect(partial.message).toContain("size");

    const complete = executeCartTool(
      {
        tool: "add_to_cart",
        productQuery: "canvas sneakers",
        variantOptions: { colour: "Blue", size: "42" },
      },
      [product],
      [],
    );
    expect(complete.status).toBe("confirmation_required");
    expect(complete.action?.variantId).toBe("v-blue-42");
  });

  it("rejects out-of-stock variant adds instead of preparing them", () => {
    const soldOut = sneaker();
    soldOut.variants = [
      { ...variant, stock_quantity: 0 },
      { ...variantBlack, stock_quantity: 0 },
    ];
    soldOut.variants[0]!.stock_quantity = 0;
    const result = executeCartTool(
      {
        tool: "add_to_cart",
        productQuery: "canvas sneakers",
        variantOptions: { colour: "Blue", size: "42" },
      },
      [soldOut],
      [],
    );
    expect(result.status).toBe("rejected");
    expect(result.message.toLowerCase()).toContain("out of stock");
  });
});

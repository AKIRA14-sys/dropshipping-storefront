import { describe, expect, it } from "vitest";
import { materializeCartLines, mergeCartMirrors, mergeCartRows, parseStoredCartRows } from "@/lib/cart-utils";
import type { Product } from "@/types/product";

const PROD_ID = "11111111-1111-4111-8111-111111111111";
const VAR_ID = "22222222-2222-4222-8222-222222222222";

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: PROD_ID,
    slug: "wireless-earbuds",
    name: "Wireless Earbuds",
    description: "",
    brand: null,
    price_ngn: 35000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "33333333-3333-4333-8333-333333333333",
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
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("cart storage parsing and row merging", () => {
  it("rejects malformed JSON or invalid UUIDs and caps merged quantities at 20", () => {
    expect(parseStoredCartRows("{not-json")).toEqual({ rows: [], valid: false });
    expect(parseStoredCartRows(JSON.stringify("oops"))).toEqual({ rows: [], valid: false });

    const parsed = parseStoredCartRows(
      JSON.stringify([
        { productId: "invalid-id", variantId: null, quantity: 2 },
        { productId: PROD_ID, variantId: null, quantity: 14 },
        { productId: PROD_ID, variantId: null, quantity: 10 },
      ]),
    );
    expect(parsed.valid).toBe(true);
    expect(parsed.rows).toEqual([{ productId: PROD_ID, variantId: null, quantity: 20 }]);
  });

  it("merges device/account mirrors idempotently without inflating quantities when guest bag is cleared", () => {
    const ownRows = [{ productId: PROD_ID, variantId: null, quantity: 2 }];
    const remoteRows = [{ productId: PROD_ID, variantId: null, quantity: 2 }];
    const guestRows = [{ productId: PROD_ID, variantId: null, quantity: 1 }];

    const firstSignIn = mergeCartRows(mergeCartMirrors(ownRows, remoteRows), guestRows);
    expect(firstSignIn).toEqual([{ productId: PROD_ID, variantId: null, quantity: 3 }]);

    // Subsequent reload after guest key is cleared must keep quantity at 3, not 4
    const nextReloadWhileOffline = mergeCartRows(mergeCartMirrors(firstSignIn, remoteRows), []);
    expect(nextReloadWhileOffline).toEqual([{ productId: PROD_ID, variantId: null, quantity: 3 }]);
  });

  it("clamps quantities to live stock and drops lines missing required variants", () => {
    const baseProduct = makeProduct({ stock_quantity: 3 });
    const clamped = materializeCartLines(
      [{ productId: PROD_ID, variantId: null, quantity: 7 }],
      [baseProduct],
    );
    expect(clamped.adjustedCount).toBe(1);
    expect(clamped.removedCount).toBe(0);
    expect(clamped.lines[0]?.quantity).toBe(3);

    const variantProduct = makeProduct({
      variants: [
        {
          id: VAR_ID,
          label: "Size M",
          sku: null,
          options: { size: "M" },
          price_ngn: 36000,
          stock_quantity: 4,
        },
      ],
    });
    const missingVariant = materializeCartLines(
      [{ productId: PROD_ID, variantId: null, quantity: 1 }],
      [variantProduct],
    );
    expect(missingVariant.lines).toHaveLength(0);
    expect(missingVariant.removedCount).toBe(1);
  });
});

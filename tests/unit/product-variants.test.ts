import { describe, expect, it } from "vitest";
import {
  buildOptionGroups,
  colourSwatchStyle,
  evaluateSelection,
  findVariant,
  optionValueState,
  variantPrice,
  variantStock,
  variantSummary,
} from "@/lib/variant-selection";
import { materializeCartLines, mergeCartRows, rowsFromCartLines } from "@/lib/cart-utils";
import type { Product, ProductVariant } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

let sequence = 0;
function variant(overrides: Partial<ProductVariant> & { options: Record<string, string> }): ProductVariant {
  sequence += 1;
  return {
    id: overrides.id ?? `variant-${sequence}`,
    label: overrides.label ?? Object.values(overrides.options).join(" / "),
    sku: overrides.sku ?? null,
    options: overrides.options,
    price_ngn: overrides.price_ngn ?? null,
    stock_quantity: overrides.stock_quantity ?? 10,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "product-1",
    slug: "mens-sneakers",
    name: "Men's Casual Sneakers",
    description: "Everyday sneakers",
    brand: "NEXTVO",
    price_ngn: 18000,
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
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 25,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const sneakers = makeProduct({
  variants: [
    variant({
      id: "v-black-42",
      options: { colour: "Black", size: "42" },
      sku: "SNK-BLK-42",
      stock_quantity: 8,
    }),
    variant({
      id: "v-black-43",
      options: { colour: "Black", size: "43" },
      sku: "SNK-BLK-43",
      stock_quantity: 4,
    }),
    variant({
      id: "v-white-42",
      options: { colour: "White", size: "42" },
      sku: "SNK-WHT-42",
      stock_quantity: 0,
    }),
    variant({
      id: "v-white-43",
      options: { colour: "White", size: "43" },
      sku: "SNK-WHT-43",
      stock_quantity: 6,
    }),
  ],
});

describe("products without variants", () => {
  const plain = makeProduct({ stock_quantity: 12 });

  it("needs no selection and is addable", () => {
    expect(buildOptionGroups(plain)).toEqual([]);
    const result = evaluateSelection(plain, {});
    expect(result.isComplete).toBe(true);
    expect(result.canAdd).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.variant).toBeNull();
  });

  it("is blocked when out of stock", () => {
    const out = evaluateSelection(makeProduct({ stock_quantity: 0 }), {});
    expect(out.canAdd).toBe(false);
    expect(out.message).toMatch(/out of stock/i);
  });

  it("falls back to the product price and stock", () => {
    expect(variantPrice(null, plain)).toBe(18000);
    expect(variantStock(null, plain)).toBe(12);
  });
});

describe("products requiring one option", () => {
  const cases = makeProduct({
    variants: [
      variant({ options: { model: "iPhone 13" }, stock_quantity: 3, price_ngn: 450000 }),
      variant({ options: { model: "iPhone 14" }, stock_quantity: 0, price_ngn: 560000 }),
    ],
  });

  it("exposes exactly one group", () => {
    const groups = buildOptionGroups(cases);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("model");
    expect(groups[0].label).toBe("Model");
  });

  it("requires the choice before adding", () => {
    const missing = evaluateSelection(cases, {});
    expect(missing.canAdd).toBe(false);
    expect(missing.missing).toEqual(["Model"]);
    expect(missing.message).toMatch(/select a model/i);
  });

  it("accepts an in-stock choice with its own price", () => {
    const ok = evaluateSelection(cases, { model: "iPhone 13" });
    expect(ok.canAdd).toBe(true);
    expect(ok.variant?.price_ngn).toBe(450000);
    expect(variantPrice(ok.variant, cases)).toBe(450000);
  });

  it("blocks the sold-out choice", () => {
    const soldOut = evaluateSelection(cases, { model: "iPhone 14" });
    expect(soldOut.canAdd).toBe(false);
    expect(soldOut.message).toMatch(/out of stock/i);
  });
});

describe("products requiring multiple options", () => {
  it("lists both groups in a stable order", () => {
    const groups = buildOptionGroups(sneakers);
    expect(groups.map((group) => group.key)).toEqual(["colour", "size"]);
    expect(groups[0].isColour).toBe(true);
    // Sizes are numeric-sorted, not insertion order.
    expect(groups[1].values).toEqual(["42", "43"]);
  });

  it("reports every unanswered group", () => {
    const result = evaluateSelection(sneakers, {});
    expect(result.missing).toEqual(["Colour", "Size"]);
    expect(result.message).toBe("Please select colour and size before adding to cart.");
  });

  it("reports a single missing group", () => {
    const result = evaluateSelection(sneakers, { colour: "Black" });
    expect(result.missing).toEqual(["Size"]);
    expect(result.message).toBe("Please select a size before adding to cart.");
  });

  it("resolves the exact combination", () => {
    const result = evaluateSelection(sneakers, { colour: "Black", size: "42" });
    expect(result.canAdd).toBe(true);
    expect(result.variant?.sku).toBe("SNK-BLK-42");
  });

  it("is case-insensitive about values", () => {
    expect(findVariant(sneakers, { Colour: "black", Size: "42" })?.id).toBe("v-black-42");
  });

  it("summarises the choice for cart display", () => {
    const chosen = findVariant(sneakers, { colour: "Black", size: "42" })!;
    expect(variantSummary(chosen)).toBe("Black · 42");
  });
});

describe("unavailable combinations", () => {
  it("marks a value unavailable only when no variant offering it has stock", () => {
    // White still has stock in size 43, so White itself stays selectable.
    expect(optionValueState(sneakers, "colour", "White", {})).toBe("available");
    expect(optionValueState(sneakers, "colour", "Black", {})).toBe("available");

    // A colour whose every combination is sold out must be disabled.
    const soldOutColour = makeProduct({
      variants: [
        variant({ options: { colour: "Red", size: "M" }, stock_quantity: 0 }),
        variant({ options: { colour: "Blue", size: "M" }, stock_quantity: 5 }),
      ],
    });
    expect(optionValueState(soldOutColour, "colour", "Red", {})).toBe("unavailable");
    expect(optionValueState(soldOutColour, "colour", "Blue", {})).toBe("available");
  });

  it("keeps sizes reachable through the current colour choice", () => {
    // White only exists in size 43, so with White selected size 42 is dead.
    expect(optionValueState(sneakers, "size", "42", { colour: "White" })).toBe("unavailable");
    expect(optionValueState(sneakers, "size", "43", { colour: "White" })).toBe("available");
    // With no colour chosen, both sizes are still reachable via Black.
    expect(optionValueState(sneakers, "size", "42", {})).toBe("available");
  });

  it("refuses a combination that exists but is sold out", () => {
    const result = evaluateSelection(sneakers, { colour: "White", size: "42" });
    expect(result.canAdd).toBe(false);
    expect(result.message).toMatch(/out of stock/i);
  });

  it("refuses a combination that does not exist at all", () => {
    const sparse = makeProduct({
      variants: [variant({ options: { colour: "Black", size: "42" }, stock_quantity: 5 })],
    });
    // "White" is not a value of this product, and no variant matches.
    const result = evaluateSelection(sparse, { colour: "White", size: "42" });
    expect(result.canAdd).toBe(false);
    expect(result.message).toMatch(/not available/i);
  });
});

describe("variant pricing", () => {
  it("uses the variant override when present and the base price when not", () => {
    const overridden = makeProduct({
      variants: [variant({ options: { size: "XL" }, price_ngn: 25000, stock_quantity: 3 })],
    });
    const plain = makeProduct({
      variants: [variant({ options: { size: "M" }, price_ngn: null, stock_quantity: 3 })],
    });
    expect(variantPrice(overridden.variants[0], overridden)).toBe(25000);
    expect(variantPrice(plain.variants[0], plain)).toBe(18000);
  });
});

describe("admin ordering and swatches", () => {
  it("follows display_order and prefers the admin label", () => {
    const ordered = makeProduct({
      variants: [variant({ options: { size: "L", colour: "Black" }, stock_quantity: 2 })],
      variant_options: [
        {
          option_key: "colour",
          option_label: "Colour",
          display_as: "swatch",
          display_order: 0,
          is_required: true,
          option_values: ["Black"],
        },
        {
          option_key: "size",
          option_label: "Size",
          display_as: "text",
          display_order: 1,
          is_required: true,
          option_values: ["L"],
        },
      ],
    });
    const groups = buildOptionGroups(ordered);
    expect(groups.map((group) => group.key)).toEqual(["colour", "size"]);
    expect(groups[0].isColour).toBe(true);
  });

  it("appends values that exist on variants but were never configured", () => {
    const configured = makeProduct({
      variants: [
        variant({ options: { colour: "Black" }, stock_quantity: 1 }),
        variant({ options: { colour: "Red" }, stock_quantity: 1 }),
      ],
      variant_options: [
        {
          option_key: "colour",
          option_label: "Colour",
          display_as: "swatch",
          display_order: 0,
          is_required: true,
          option_values: ["Black"],
        },
      ],
    });
    expect(buildOptionGroups(configured)[0].values).toEqual(["Black", "Red"]);
  });

  it("gives known colours a real swatch and unknown ones a neutral chip", () => {
    expect(colourSwatchStyle("Black").background).toBe("#111827");
    expect(colourSwatchStyle("Teal").background).toBe("#0d9488");
    expect(colourSwatchStyle("Unobtainium").background).toBe("#e5e7eb");
    // Light colours need a visible ring on a white card.
    expect(colourSwatchStyle("White").border).toContain("#9ca3af");
  });
});

describe("cart lines keep variants separate", () => {
  it("does not merge different combinations of the same product", () => {
    const merged = mergeCartRows(
      [{ productId: "product-1", variantId: "v-black-42", quantity: 1 }],
      [{ productId: "product-1", variantId: "v-white-43", quantity: 1 }],
    );
    expect(merged).toHaveLength(2);
  });

  it("does merge the same combination", () => {
    const merged = mergeCartRows(
      [{ productId: "product-1", variantId: "v-black-42", quantity: 1 }],
      [{ productId: "product-1", variantId: "v-black-42", quantity: 2 }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].quantity).toBe(3);
  });

  it("materialises readable option labels for the cart", () => {
    const { lines } = materializeCartLines(
      [{ productId: "product-1", variantId: "v-black-42", quantity: 1 }],
      [sneakers],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].variantLabel).toBe("Black · 42");
    expect(lines[0].options).toEqual([
      { label: "Colour", value: "Black" },
      { label: "Size", value: "42" },
    ]);
  });

  it("drops a variant that disappeared and clamps quantity to stock", () => {
    const gone = materializeCartLines(
      [{ productId: "product-1", variantId: "v-deleted", quantity: 1 }],
      [sneakers],
    );
    expect(gone.lines).toHaveLength(0);
    expect(gone.removedCount).toBe(1);

    const overRequested = materializeCartLines(
      [{ productId: "product-1", variantId: "v-black-43", quantity: 9 }],
      [sneakers],
    );
    expect(overRequested.lines[0].quantity).toBe(4);
    expect(overRequested.adjustedCount).toBe(1);
  });

  it("drops a sold-out combination", () => {
    const soldOut = materializeCartLines(
      [{ productId: "product-1", variantId: "v-white-42", quantity: 1 }],
      [sneakers],
    );
    expect(soldOut.lines).toHaveLength(0);
  });

  it("round-trips cart lines back to stored rows", () => {
    const { lines } = materializeCartLines(
      [{ productId: "product-1", variantId: "v-black-42", quantity: 2 }],
      [sneakers],
    );
    expect(rowsFromCartLines(lines)).toEqual([
      { productId: "product-1", variantId: "v-black-42", quantity: 2 },
    ]);
  });
});

describe("pre-order variant stock exemption", () => {
  const preorder: PreorderInfo = {
    fulfilmentType: "pre_order",
    preorderEnabled: true,
    minDeliveryDays: 14,
    maxDeliveryDays: 25,
    preorderMessage: "",
  };
  const zeroStockVariants = [
    variant({ id: "zero-black", options: { colour: "Black", size: "42" }, stock_quantity: 0 }),
    variant({ id: "zero-white", options: { colour: "White", size: "42" }, stock_quantity: 0 }),
  ];

  it("allows valid pre-order options even when every physical variant is at zero", () => {
    const product = makeProduct({ variants: zeroStockVariants, fulfilment: preorder, stock_quantity: 0 });
    const result = evaluateSelection(product, { colour: "Black", size: "42" });
    expect(result.canAdd).toBe(true);
    expect(result.variant?.id).toBe("zero-black");
    expect(optionValueState(product, "colour", "White", {})).toBe("available");
  });

  it("does not extend the exemption to disabled pre-order configuration", () => {
    const product = makeProduct({
      variants: zeroStockVariants,
      fulfilment: { ...preorder, preorderEnabled: false },
      stock_quantity: 0,
    });
    expect(evaluateSelection(product, { colour: "Black", size: "42" }).canAdd).toBe(false);
    expect(optionValueState(product, "colour", "Black", {})).toBe("unavailable");
  });

  it("does not extend the exemption to an invalid estimate range", () => {
    const product = makeProduct({
      variants: zeroStockVariants,
      fulfilment: { ...preorder, minDeliveryDays: 30, maxDeliveryDays: 10 },
      stock_quantity: 0,
    });
    expect(evaluateSelection(product, { colour: "Black", size: "42" }).canAdd).toBe(false);
    expect(optionValueState(product, "colour", "Black", {})).toBe("unavailable");
  });

  it("allows a variant-free zero-stock pre-order but not an ordinary sold-out product", () => {
    const preorderProduct = makeProduct({ stock_quantity: 0, fulfilment: preorder });
    expect(evaluateSelection(preorderProduct, {}).canAdd).toBe(true);
    expect(evaluateSelection(makeProduct({ stock_quantity: 0 }), {}).canAdd).toBe(false);
  });
});

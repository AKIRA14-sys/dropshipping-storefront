import { describe, expect, it } from "vitest";
import { buildProductContext, suggestedQuestionsFor } from "@/lib/ai-product-context";
import type { Product, ProductVariant } from "@/types/product";
import type { ProductFulfilment } from "@/lib/preorder-contract";

const preOrderFulfilment: ProductFulfilment = {
  type: "PRE_ORDER",
  preOrder: {
    enabled: true,
    estimateMinDays: 14,
    estimateMaxDays: 25,
    message: "Ordered from our overseas supplier after successful payment.",
  },
};

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    slug: "camera-pro-x2",
    name: "Camera Pro X2",
    description: "A mirrorless camera with a 24MP sensor and 4K video recording.",
    brand: null,
    price_ngn: 150000,
    compare_at_price_ngn: 180000,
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
    attributes: { key_features: ["24MP sensor", "4K video"] },
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 4,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

const variant: ProductVariant = {
  id: "v-1",
  label: "Black / 42",
  sku: null,
  options: { colour: "Black", size: "42" },
  price_ngn: 150000,
  stock_quantity: 2,
};

describe("structured product context (Parts 2.2 + 6)", () => {
  it("builds facts only from the real record: name, price, description, features", () => {
    const context = buildProductContext(product());
    const facts = context.facts.join("\n");
    expect(facts).toContain("Camera Pro X2");
    expect(facts).toContain("150,000");
    expect(facts).toContain("24MP sensor");
    expect(facts).toContain("4K video recording");
    // Nothing invented: no warranty/battery claims exist in the record
    expect(facts.toLowerCase()).not.toContain("warranty");
    expect(facts.toLowerCase()).not.toContain("battery");
    // Confirmed-specs-only disclaimer for the model
    expect(facts).toContain("confirmed");
  });

  it("lists real variants with options, prices and stock", () => {
    const context = buildProductContext(product({ variants: [variant] }));
    const facts = context.facts.join("\n");
    expect(facts).toContain("Black");
    expect(facts).toContain("42");
  });

  it("describes pre-order fulfilment with the real window, labelled as an estimate", () => {
    const context = buildProductContext(product({ fulfilment: preOrderFulfilment, stock_quantity: 0 }));
    expect(context.fulfilmentLine).toContain("Pre-Order");
    expect(context.fulfilmentLine).toContain("14");
    expect(context.fulfilmentLine).toContain("25");
    expect(context.fulfilmentLine).toContain("estimate, not a guaranteed date");
  });

  it("describes in-stock items honestly, including out-of-stock", () => {
    const inStock = buildProductContext(product());
    expect(inStock.fulfilmentLine.toLowerCase()).toContain("in stock");
    const soldOut = buildProductContext(product({ stock_quantity: 0 }));
    expect(soldOut.fulfilmentLine.toLowerCase()).toContain("out of stock");
  });

  it("suggests variant-relevant quick questions only (no colour/size question without variants)", () => {
    const withVariants = suggestedQuestionsFor(product({ variants: [variant] }));
    expect(withVariants.some((q) => /colou?rs/i.test(q))).toBe(true);
    expect(withVariants.some((q) => /sizes/i.test(q))).toBe(true);

    const noVariants = suggestedQuestionsFor(product());
    expect(noVariants.some((q) => /colou?rs/i.test(q))).toBe(false);
    expect(noVariants.some((q) => /sizes/i.test(q))).toBe(false);
  });

  it("always includes the core product questions and delivery/pre-order questions", () => {
    const questions = suggestedQuestionsFor(product({ fulfilment: preOrderFulfilment }));
    expect(questions.some((q) => /what does this product do/i.test(q))).toBe(true);
    expect(questions.some((q) => /how do i use/i.test(q))).toBe(true);
    expect(questions.some((q) => /pre-order/i.test(q))).toBe(true);
    expect(questions.some((q) => /delivery take/i.test(q))).toBe(true);
    expect(questions.some((q) => /similar/i.test(q))).toBe(true);
    expect(questions.length).toBeGreaterThanOrEqual(8);
    expect(questions.length).toBeLessThanOrEqual(10);
  });
});

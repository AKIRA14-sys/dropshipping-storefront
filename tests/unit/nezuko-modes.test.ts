import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "@/lib/ai-context";
import { localOnlyAnswer } from "@/lib/ai-respond";
import { buildProductContext } from "@/lib/ai-product-context";
import { settingsFromStore } from "@/lib/ai-profile";
import { DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import type { AssistantContext } from "@/lib/ai-context";
import type { Product, ProductVariant } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

const settings = DEFAULT_STORE_SETTINGS;
const ai = settingsFromStore(settings, null);

const preOrderFulfilment: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "Ordered from our overseas supplier after successful payment.",
};

const variant: ProductVariant = {
  id: "v-blue-42",
  label: "Blue / 42",
  sku: null,
  options: { colour: "Blue", size: "42" },
  price_ngn: 30000,
  stock_quantity: 2,
};

function sneaker(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    slug: "canvas-sneakers",
    name: "Canvas Sneakers",
    description: "Lightweight everyday canvas sneakers.",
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
    variants: [variant],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 0,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function contextWith(product: Product): AssistantContext {
  return {
    settings,
    ai,
    profile: null,
    zones: [],
    products: [product],
    page: { path: `/products/${product.slug}`, productSlug: product.slug },
    productContext: buildProductContext(product),
  };
}

describe("three NEZUKO modes (Part 2)", () => {
  it("product-page mode injects the real product record into the prompt", () => {
    const prompt = buildSystemPrompt(contextWith(sneaker()), new Set());
    expect(prompt).toContain("Canvas Sneakers");
    expect(prompt).toContain("Lightweight everyday canvas sneakers.");
    expect(prompt).toContain("Blue");
    expect(prompt).toMatch(/focus on (this|the current) product/i);
  });

  it("product-page mode carries real fulfilment truth and estimate labelling", () => {
    const preOrder = sneaker({ fulfilment: preOrderFulfilment, stock_quantity: 0 });
    const prompt = buildSystemPrompt(contextWith(preOrder), new Set());
    expect(prompt).toContain("Pre-Order");
    expect(prompt).toContain("estimate, not a guaranteed date");
  });

  it("labels zero-stock pre-orders in the general catalogue prompt", () => {
    const preOrder = sneaker({ fulfilment: preOrderFulfilment, stock_quantity: 0, variants: [] });
    const general: AssistantContext = {
      ...contextWith(preOrder),
      page: { path: "/" },
      productContext: undefined,
    };
    const prompt = buildSystemPrompt(general, new Set([preOrder.slug]));
    expect(prompt).toContain("Pre-Order from overseas");
    expect(prompt).toContain("14–25 days");
    expect(prompt).toContain("estimate, not guaranteed");
  });

  it("does not call a pre-order recommendation ordinary in-stock inventory", () => {
    const preOrder = sneaker({ fulfilment: preOrderFulfilment, stock_quantity: 0, variants: [] });
    const general: AssistantContext = {
      ...contextWith(preOrder),
      page: { path: "/" },
      productContext: undefined,
    };
    const answer = localOnlyAnswer(general, "Canvas Sneakers", []);
    expect(answer.reply).toContain("available for pre-order");
    expect(answer.reply).not.toContain("it's in stock");
  });

  it("homepage mode has no product-specific block", () => {
    const general: AssistantContext = {
      ...contextWith(sneaker()),
      page: { path: "/" },
      productContext: undefined,
    };
    const prompt = buildSystemPrompt(general, new Set());
    expect(prompt).not.toMatch(/focus on (this|the current) product/i);
    expect(prompt).not.toContain("Lightweight everyday canvas sneakers.");
  });
});

describe("deterministic product answers from the real record (Parts 2.2 + 6)", () => {
  it("answers colour and size questions from real variants", () => {
    const context = contextWith(sneaker());
    const colours = localOnlyAnswer(context, "What colours are available?", []);
    expect(colours.reply).toContain("Blue");
    const sizes = localOnlyAnswer(context, "What sizes are available?", []);
    expect(sizes.reply).toContain("42");
  });

  it("answers pre-order and delivery questions from real fulfilment config", () => {
    const preOrder = sneaker({ fulfilment: preOrderFulfilment, stock_quantity: 0 });
    const context = contextWith(preOrder);
    const preOrderAnswer = localOnlyAnswer(context, "Is this product on pre-order?", []);
    expect(preOrderAnswer.reply).toContain("Pre-Order");
    expect(preOrderAnswer.reply).toContain("estimate, not a guaranteed date");
    const delivery = localOnlyAnswer(context, "How long does delivery take?", []);
    expect(delivery.reply).toContain("14");
    expect(delivery.reply).toContain("25");
  });

  it("answers availability honestly for out-of-stock in-stock items", () => {
    const context = contextWith(sneaker()); // variants in stock
    const available = localOnlyAnswer(context, "Is this product available?", []);
    expect(available.reply.toLowerCase()).toContain("available");
    const soldOutContext = contextWith(sneaker({ variants: [{ ...variant, stock_quantity: 0 }] }));
    const soldOut = localOnlyAnswer(soldOutContext, "Is this product available?", []);
    expect(soldOut.reply.toLowerCase()).toContain("out of stock");
  });

  it("still handles general store questions while on a product page", () => {
    const context = contextWith(sneaker());
    const pod = localOnlyAnswer(context, "Do you deliver to Lagos?", []);
    expect(pod.reply.length).toBeGreaterThan(10);
    expect(pod.source).toBe("local");
  });
});

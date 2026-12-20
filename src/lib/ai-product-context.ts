/**
 * Structured product context for NEZUKO (Parts 2.2, 6, 15).
 *
 * Turns a real product record into: (a) grounded FACTS lines for the model,
 * (b) an honest availability/fulfilment line (pre-order estimates are always
 * labelled as estimates), and (c) quick questions that fit the actual product
 * (no colour question without colour options). Isomorphic on purpose: the same
 * builder feeds the server prompt and the product-page assistant panel.
 */
import type { Product } from "@/types/product";
import type { AiProductCard } from "@/types/ai-assistant";
import { formatPrice } from "@/lib/utils";

export interface ProductContext {
  product: Product;
  facts: string[];
  quickQuestions: string[];
  fulfilmentLine: string;
  card: AiProductCard;
}

export function fulfilmentLineFor(product: Product): string {
  if (product.preOrderBlocked) {
    return "This item cannot be ordered right now (pre-order details unavailable).";
  }
  if (product.fulfilment?.type === "PRE_ORDER") {
    const config = product.fulfilment.preOrder;
    const window =
      config && config.estimateMinDays !== null && config.estimateMaxDays !== null
        ? `estimated delivery takes ${config.estimateMinDays}–${config.estimateMaxDays} days (estimate, not a guaranteed date)`
        : "an estimated delivery window will be confirmed before dispatch";
    return `Pre-Order: ships from our overseas supplier after payment — ${window}.`;
  }
  const inStock = product.variants.length
    ? product.variants.some((variant) => variant.stock_quantity > 0)
    : product.stock_quantity > 0;
  return inStock ? "In stock and ready to dispatch from Nigeria." : "Currently out of stock in Nigeria.";
}

export function buildProductContext(product: Product): ProductContext {
  const facts: string[] = [];
  facts.push(`Product: ${product.name}${product.brand ? ` by ${product.brand}` : ""}.`);
  facts.push(
    `Category: ${product.category_name}${product.subcategory_name ? ` / ${product.subcategory_name}` : ""}.`,
  );
  facts.push(
    `Price: ${formatPrice(product.price_ngn)}${
      product.compare_at_price_ngn ? ` (reduced from ${formatPrice(product.compare_at_price_ngn)})` : ""
    }.`,
  );
  facts.push(`Description: ${product.description?.trim() || "No description provided."}`);

  const features = Array.isArray(product.attributes?.key_features)
    ? (product.attributes.key_features as unknown[]).map(String).filter(Boolean)
    : [];
  if (features.length) facts.push(`Confirmed key features: ${features.join("; ")}.`);

  for (const variant of product.variants) {
    const options = Object.entries(variant.options ?? {})
      .map(([key, value]) => `${key}: ${value}`)
      .join(", ");
    const price =
      typeof variant.price_ngn === "number" ? formatPrice(variant.price_ngn) : formatPrice(product.price_ngn);
    const stockLine = variant.stock_quantity > 0 ? `${variant.stock_quantity} in stock` : "out of stock";
    facts.push(
      `Variant ${variant.label ?? options}: ${options ? `${options} — ` : ""}${price}, ${stockLine}.`,
    );
  }

  facts.push(`Availability: ${fulfilmentLineFor(product)}`);
  facts.push(
    "Only the specifications listed above are confirmed for this product. If a customer asks for a specification that is not listed here, say that it is not confirmed for this product — never guess it.",
  );

  return {
    product,
    facts,
    quickQuestions: suggestedQuestionsFor(product),
    fulfilmentLine: fulfilmentLineFor(product),
    card: {
      id: product.id,
      slug: product.slug,
      name: product.name,
      priceNgn: product.price_ngn,
      compareAtNgn: product.compare_at_price_ngn,
      imageUrl: product.image_url,
      inStock:
        product.fulfilment?.type === "PRE_ORDER"
          ? !product.preOrderBlocked
          : product.variants.length
            ? product.variants.some((variant) => variant.stock_quantity > 0)
            : product.stock_quantity > 0,
      categoryName: product.category_name,
      variantId: product.variants[0]?.id ?? null,
    },
  };
}

export function suggestedQuestionsFor(product: Product): string[] {
  const hasColourOption = product.variants.some((variant) =>
    Object.keys(variant.options ?? {}).some((key) => /colou?r/i.test(key)),
  );
  const hasSizeOption = product.variants.some((variant) =>
    Object.keys(variant.options ?? {}).some((key) => /size/i.test(key)),
  );
  const questions = [
    "What does this product do?",
    "How do I use this product?",
    "What are its main features?",
    "What makes this product useful?",
    "Is this product available?",
  ];
  if (hasColourOption) questions.push("What colours are available?");
  if (hasSizeOption) questions.push("What sizes are available?");
  questions.push(
    "Is this product on pre-order?",
    "How long does delivery take?",
    "Are there similar products?",
  );
  return questions;
}

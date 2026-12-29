import "server-only";
import {
  budgetMatches,
  containsSupplierName,
  extractNairaAmounts,
  formatBirthday,
  naira,
  SAFE_PRICE_FALLBACK,
} from "@/lib/ai-assistant";
import {
  productCanPreorder,
  productDisplayPrice,
  productHasStock,
  productIsPreorder,
} from "@/lib/catalog-helpers";
import { matchShippingZone } from "@/lib/shipping";
import type { Product } from "@/types/product";
import type { ShippingZone } from "@/types/shipping";
import type { AiChatTurn, AiProductCard, AiProfile, AiSettings } from "@/types/ai-assistant";
import type { StoreSettings } from "@/types/store-settings";
import type { ProductContext } from "@/lib/ai-product-context";

export interface AssistantContext {
  settings: StoreSettings;
  ai: AiSettings;
  profile: AiProfile | null;
  zones: ShippingZone[];
  products: Product[];
  page?: { path: string; productSlug?: string };
  /** Set when the shopper is on a product page (product-page mode). */
  productContext?: ProductContext;
  turnstile?: number;
}

const MAX_PRODUCTS_IN_PROMPT = 18;

export function productToCard(product: Product): AiProductCard {
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    priceNgn: productDisplayPrice(product),
    compareAtNgn: product.compare_at_price_ngn,
    imageUrl: product.image_url,
    inStock: productHasStock(product),
    categoryName: product.category_name,
    variantId: product.variants[0]?.id ?? null,
  };
}

/** Products the customer would plausibly want: in stock, in their taste and budget. */
export function rankProductsForProfile(products: Product[], profile: AiProfile | null, limit = 4): Product[] {
  const inStock = products.filter((product) => productHasStock(product));
  const preferred = profile?.interestCategories?.length
    ? inStock.filter((product) => profile.interestCategories.includes(product.category_slug))
    : inStock;
  const pool = preferred.length ? preferred : inStock;

  const scored = pool
    .map((product) => {
      const price = productDisplayPrice(product);
      let score = 0;
      if (profile?.budgetBand && budgetMatches(profile.budgetBand, price)) score += 30;
      if (product.featured) score += 8;
      if (product.is_new_arrival) score += 5;
      if (product.compare_at_price_ngn && product.compare_at_price_ngn > price) score += 6;
      if (product.paid_units_sold) score += Math.min(10, product.paid_units_sold);
      return { product, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((entry) => entry.product);
}

function keywordScore(product: Product, terms: string[]): number {
  if (!terms.length) return 0;
  const haystack = [
    product.name,
    product.brand ?? "",
    product.category_name,
    product.subcategory_name ?? "",
    ...(product.search_terms ?? []),
    String(product.attributes?.short_description ?? ""),
    ...(Array.isArray(product.attributes?.key_features)
      ? (product.attributes.key_features as unknown[]).map(String)
      : []),
  ]
    .join(" ")
    .toLowerCase();

  return terms.reduce((total, term) => (term.length > 2 && haystack.includes(term) ? total + 3 : total), 0);
}

export function searchProducts(products: Product[], query: string, limit = 4): Product[] {
  const terms = query
    .toLowerCase()
    .replace(/[^a-z0-9₦\s]/g, " ")
    .split(/\s+/)
    .filter((term) => term.length > 2)
    .slice(0, 8);
  if (!terms.length) return [];

  return products
    .filter((product) => productHasStock(product))
    .map((product) => ({ product, score: keywordScore(product, terms) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || productDisplayPrice(a.product) - productDisplayPrice(b.product))
    .slice(0, limit)
    .map((entry) => entry.product);
}

function catalogueFulfilmentFact(product: Product): string {
  if (productIsPreorder(product)) {
    if (!productCanPreorder(product)) return " — Pre-Order unavailable";
    const info = product.fulfilment;
    const estimate =
      info?.minDeliveryDays != null && info.maxDeliveryDays != null
        ? `, estimated delivery ${info.minDeliveryDays}–${info.maxDeliveryDays} days (estimate, not guaranteed)`
        : "";
    return ` — Pre-Order from overseas${estimate}`;
  }
  return productHasStock(product) ? " — in stock" : " — out of stock";
}

function deliveryLine(context: AssistantContext, stateRegion: string): string {
  const zone = matchShippingZone(context.zones, stateRegion);
  if (!zone) return "Delivery fee depends on your state — Akira will confirm it on WhatsApp.";
  const isOyo = stateRegion.trim().toLowerCase() === "oyo";
  const fee = isOyo ? Math.max(context.settings.ibadanDeliveryFeeNgn, zone.fee_ngn) : zone.fee_ngn;
  const days =
    zone.estimated_days_min && zone.estimated_days_max
      ? `${zone.estimated_days_min}–${zone.estimated_days_max} days`
      : "a few days";
  return `${zone.name}: delivery is ${naira(fee)} and takes about ${days}.`;
}

export function buildSystemPrompt(context: AssistantContext, cardSlugs: Set<string>): string {
  const { settings, ai, profile } = context;
  const parts: string[] = [];

  parts.push(
    `You are ${ai.assistantName}, the shopping assistant inside NEXTVO — a real Nigerian online store run by ${settings.ownerName} at ${settings.storeLocation}.`,
  );
  parts.push(
    [
      "RULES (never break these):",
      "1. Answer in short, warm, simple English — 1 to 3 short sentences. Never write long paragraphs, never use markdown headings.",
      "2. Only state a price, fee or delivery estimate that appears in the FACTS below. If a figure is not in FACTS, say you will confirm it on WhatsApp.",
      "3. Never invent reviews, stock numbers, discounts you were not given, or delivery dates outside FACTS.",
      "4. Never mention suppliers, other marketplaces, or how products are sourced.",
      "5. Never claim to be a human. You are NEXTVO's assistant.",
      "6. If the shopper is angry, asks for a refund, wants a discount, or asks something outside the store, reply briefly and set the handoff flag — say you are passing them to Akira on WhatsApp.",
      "7. Use the Naira sign ₦. Keep product names exactly as given.",
      "8. Never ask for a card number, PIN or password.",
    ].join("\n"),
  );

  parts.push(
    [
      "FACTS:",
      `- Owner: ${settings.ownerName}. Location: ${settings.storeLocation}.`,
      `- Working hours: ${settings.workingHours}.`,
      `- Pay on Delivery: ${settings.podEnabled ? `available (${settings.podCoverage === "nationwide" ? "nationwide" : "Ibadan / Oyo State only"})` : "currently not available"}.`,
      `- Commitment fee: ${naira(settings.commitmentFeeIbadanNgn)} inside Ibadan, ${naira(settings.commitmentFeeOutsideNgn)} outside Ibadan. It is part of the order total, not an extra charge.`,
      `- Ibadan delivery: ${settings.ibadanSameDayNote} Standard Ibadan delivery fee ${naira(settings.ibadanDeliveryFeeNgn)}.`,
      `- Outside Ibadan: ${settings.outsideIbadanDeliveryNote}`,
      `- Returns: ${settings.returnPolicySummary} (${settings.returnWindowDaysMin}–${settings.returnWindowDaysMax} days).`,
      `- Inspect before paying balance: ${settings.inspectBeforeBalanceEnabled ? "yes, the customer may open and test the item before paying the rider the balance." : "not offered."}`,
      `- Pre-dispatch video: ${settings.preDispatchVideoEnabled ? "available on request at checkout." : "not offered."}`,
    ].join("\n"),
  );

  if (profile) {
    const profileLines = [`- Name: ${profile.displayName || "not given"}.`];
    if (profile.stateRegion)
      profileLines.push(`- State: ${profile.stateRegion}. ${deliveryLine(context, profile.stateRegion)}`);
    if (profile.birthDay && profile.birthMonth)
      profileLines.push(
        `- Birthday: ${formatBirthday(profile.birthDay, profile.birthMonth)} (never bring it up unless it is today or within 3 days).`,
      );
    if (profile.budgetBand) profileLines.push(`- Budget preference: ${profile.budgetBand}.`);
    if (profile.interestCategories.length)
      profileLines.push(`- Likes: ${profile.interestCategories.join(", ")}.`);
    parts.push(["CUSTOMER:", ...profileLines].join("\n"));
  }

  if (ai.faqNotes.trim()) {
    parts.push(`STORE NOTES FROM AKIRA (highest priority):\n${ai.faqNotes.trim().slice(0, 1200)}`);
  }

  const catalogue = context.products
    .filter((product) => cardSlugs.has(product.slug))
    .slice(0, MAX_PRODUCTS_IN_PROMPT)
    .map((product) => {
      const price = productDisplayPrice(product);
      return `- ${product.name} (${product.slug}) — ${naira(price)} — ${product.category_name}${catalogueFulfilmentFact(product)}`;
    });
  if (catalogue.length) parts.push(`CURRENT CATALOGUE MATCHES:\n${catalogue.join("\n")}`);

  if (context.productContext) {
    const { product, facts, fulfilmentLine } = context.productContext;
    parts.push(
      [
        `PRODUCT FOCUS — the shopper is viewing this product right now: "${product.name}". Focus on this product and keep it as the main topic while questions are about it.`,
        ...facts.map((line) => `- ${line}`),
        `- Fulfilment: ${fulfilmentLine}`,
        "Answer questions about this product using the facts above. General category knowledge may explain how such products work in principle, but never invent specifications, compatibility, warranty, accessories, battery life, materials, dimensions or performance for this product. If asked to compare products or find similar items, use only the catalogue facts provided here.",
      ].join("\n"),
    );
  } else if (context.page?.productSlug)
    parts.push(`The shopper is currently viewing the product with slug "${context.page.productSlug}".`);

  return parts.join("\n\n").slice(0, 7000);
}

/** Numbers NEZUKO is allowed to say. Anything else is treated as a hallucination. */
export function allowedNairaValues(context: AssistantContext): Set<number> {
  const values = new Set<number>([
    context.settings.ibadanDeliveryFeeNgn,
    context.settings.commitmentFeeIbadanNgn,
    context.settings.commitmentFeeOutsideNgn,
    context.ai.birthdayDiscountNgn,
    context.ai.birthdayMinOrderNgn,
    0,
  ]);
  for (const zone of context.zones) {
    values.add(zone.fee_ngn);
    if (zone.free_shipping_threshold_ngn !== null) values.add(zone.free_shipping_threshold_ngn);
  }
  for (const product of context.products) {
    values.add(productDisplayPrice(product));
    if (product.compare_at_price_ngn) values.add(product.compare_at_price_ngn);
    for (const variant of product.variants) if (variant.price_ngn) values.add(variant.price_ngn);
  }
  return values;
}

/**
 * Replaces a reply that quotes an unknown price with an honest deferral.
 * A wrong price is the one hallucination that costs real money, so the reply
 * is dropped entirely rather than patched.
 */
export function guardReply(text: string, context: AssistantContext): { text: string; blocked: boolean } {
  if (containsSupplierName(text)) return { text: SAFE_PRICE_FALLBACK, blocked: true };
  const allowed = allowedNairaValues(context);
  const unknown = extractNairaAmounts(text).filter((amount) => !allowed.has(amount));
  if (unknown.length) return { text: SAFE_PRICE_FALLBACK, blocked: true };
  return { text, blocked: false };
}

const HANDOFF_PATTERN =
  /(whatsapp|akira|human|speak to (someone|a person)|refund|complain|manager|discount|negotiat|cheaper)/i;

export function needsHandoff(reply: string, turns: AiChatTurn[]): boolean {
  if (HANDOFF_PATTERN.test(reply)) return true;
  const lastUser = [...turns].reverse().find((turn) => turn.role === "user");
  return Boolean(lastUser && /(refund|complain|woman|manager|scam|fake|cheat|angry)/i.test(lastUser.content));
}

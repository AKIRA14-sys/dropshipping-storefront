/**
 * NEZUKO cart tools (Part 7) — the ONLY side effects NEZUKO may perform on the
 * storefront cart, and every one of them requires explicit customer
 * confirmation and server-side validation against the real catalogue.
 *
 * Checkout, order placement, payments and Paystack transactions are NOT tools:
 * they are hard-blocked at this permission layer and again at the assistant
 * API. This module never mutates anything — it returns validated actions the
 * storefront cart applies after the customer confirms.
 */
import type { Product } from "@/types/product";
import { productCanPreorder, productIsPreorder } from "@/lib/catalog-helpers";
import { formatPrice } from "@/lib/utils";

export const ALLOWED_CART_TOOLS = [
  "add_to_cart",
  "remove_from_cart",
  "update_cart_item",
  "summarise_cart",
] as const;

export type CartToolName = (typeof ALLOWED_CART_TOOLS)[number];

export interface AiCartLine {
  productId: string;
  variantId: string | null;
  quantity: number;
}

export interface CartToolRequest {
  tool: string;
  productQuery?: string;
  variantOptions?: { colour?: string; size?: string };
  quantity?: number;
  cartItems?: AiCartLine[];
}

export interface CartToolAction {
  type: "add" | "remove" | "update";
  productId: string;
  variantId: string | null;
  quantity: number;
}

export interface CartToolResult {
  status: "confirmation_required" | "summary" | "variant_required" | "rejected" | "executed";
  action?: CartToolAction;
  message: string;
}

const DENIED_TOOL_MESSAGE =
  "I can't run checkout or payments — only you can complete checkout and payment yourself on the storefront. I'm happy to help you with your cart first.";

const COLOUR_WORDS =
  "black|white|red|blue|green|yellow|pink|purple|orange|brown|grey|gray|gold|silver|navy|beige|cream";
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

function parseQuantity(text: string): number | undefined {
  const digit = text.match(/\b(\d{1,3})\b/);
  if (digit && !/^\d{4,}$/.test(digit[1]!)) {
    const value = Number(digit[1]);
    if (value >= 1 && value <= 99) return value;
  }
  for (const [word, value] of Object.entries(NUMBER_WORDS)) {
    if (new RegExp(`\\b${word}\\b`).test(text)) return value;
  }
  return undefined;
}

/**
 * Parses natural cart requests ("add the blue one", "add two", "remove the
 * sneakers", "change it to 2", "what's in my cart"). Returns null when the
 * message is not a cart request.
 */
export function parseCartIntent(message: string): CartToolRequest | null {
  const text = message
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (
    /(what|whats|show|review|summarise|summarize|view).{0,20}\bcart\b|\bcart\b.{0,15}(summary|contents|inside)/.test(
      text,
    )
  ) {
    return { tool: "summarise_cart" };
  }

  const remove = text.match(
    /\b(remove|delete|take out|drop)\b\s*(?:the|my|this|it)?\s*(?:item|product)?\s*(?:from my cart)?\s*(.*)/,
  );
  if (remove) {
    const query = (remove[2] ?? "").replace(/\bfrom my cart\b|\bitem\b|\bproduct\b/g, "").trim();
    return { tool: "remove_from_cart", productQuery: query || undefined };
  }

  const update = text.match(
    /\b(change|update|adjust|set|make)\b.{0,30}\bto\s+(\d+|one|two|three|four|five|six)\b/,
  );
  if (update) {
    const quantity = parseQuantity(update[2] ?? "");
    if (quantity) return { tool: "update_cart_item", quantity };
  }

  const add = /\badd\b|into (my|the) cart|to (my|the) cart|\bput (this|it|one|two|three|them|\d)/.test(text);
  if (add) {
    const colour = text.match(new RegExp(`\\b(${COLOUR_WORDS})\\b`))?.[1];
    const size = text.match(/\bsize\s*(\w{1,4})\b/)?.[1] ?? text.match(/\b(?:size)\b/)?.[1];
    const request: CartToolRequest = { tool: "add_to_cart" };
    const quantity = parseQuantity(text.replace(new RegExp(`\\b(${COLOUR_WORDS})\\b`, "g"), ""));
    if (quantity) request.quantity = quantity;
    if (colour || size) {
      request.variantOptions = {
        ...(colour ? { colour: colour.charAt(0).toUpperCase() + colour.slice(1) } : {}),
        ...(size ? { size: size.toUpperCase() === size ? size : size } : {}),
      };
    }
    const query = text
      .replace(
        /\b(add|put|include|get me|buy|the|my|this|it|please|to|into|cart|one|two|three|four|five|six|seven|eight|nine|ten)\b/g,
        " ",
      )
      .replace(new RegExp(`\\b(${COLOUR_WORDS})\\b`, "g"), " ")
      .replace(/\bsize\s*\w{1,4}\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (query.length > 2) request.productQuery = query;
    return request;
  }
  return null;
}

/**
 * Checkout, order-placement and payment requests — including questions — get
 * the personal-checkout explanation. NEZUKO may explain checkout and point the
 * customer to the checkout page; it may never act on it.
 */
export function isBlockedCheckoutIntent(message: string): boolean {
  const text = message
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
  return /\b(check ?out|pay(ment|ments)?|paystack|place (my |the |an )?order|order (it |this |now)|buy (it |this )?now|purchase (it|this|now)|complete (my |the )?order|make (the |a )?payment|pay (now|with|for|on)|transaction|charge (me|my card))\b/.test(
    text,
  );
}

export const CHECKOUT_EXPLANATION =
  "You'll need to complete checkout and payment yourself — I can't place orders, check out, or handle payments for you. Your cart is saved in the storefront: open the cart and tap Checkout when you're ready. I can keep helping you choose products or update your cart first.";

function findProduct(products: Product[], query?: string): Product | undefined {
  if (!query) return undefined;
  const q = query.toLowerCase();
  return (
    products.find((product) => product.name.toLowerCase().includes(q)) ??
    products.find((product) => product.slug.includes(q)) ??
    products.find((product) => (product.search_terms ?? []).some((term) => term.toLowerCase().includes(q)))
  );
}

function findVariant(product: Product, options?: { colour?: string; size?: string }) {
  const wanted = Object.entries(options ?? {}).filter(([, value]) => value);
  if (!wanted.length) return { variant: product.variants[0] ?? null, missing: missingOptionKeys(product) };
  const variant = product.variants.find((candidate) =>
    wanted.every(([key, value]) => {
      const entry = Object.entries(candidate.options ?? {}).find(([optionKey]) =>
        optionKey.toLowerCase().includes(key.toLowerCase()),
      );
      return entry ? entry[1].toLowerCase() === String(value).toLowerCase() : false;
    }),
  );
  return { variant: variant ?? null, missing: variant ? [] : missingOptionKeys(product) };
}

function missingOptionKeys(product: Product): string[] {
  const keys = new Set<string>();
  for (const variant of product.variants) {
    for (const key of Object.keys(variant.options ?? {})) keys.add(key.toLowerCase());
  }
  return [...keys];
}

function isPurchasable(product: Product, variant: { stock_quantity: number } | null): boolean {
  if (productIsPreorder(product)) return productCanPreorder(product);
  return variant ? variant.stock_quantity > 0 : productHasStockSimple(product);
}

function productHasStockSimple(product: Product): boolean {
  if (product.variants.length) return product.variants.some((variant) => variant.stock_quantity > 0);
  return product.stock_quantity > 0;
}

/**
 * Validates a cart tool request against the real catalogue and returns either
 * a confirmation request (mutations), a server-priced summary, a variant
 * clarification, or a rejection. Nothing is mutated here.
 */
export function executeCartTool(
  request: CartToolRequest,
  products: Product[],
  cartItems: AiCartLine[],
): CartToolResult {
  if (!ALLOWED_CART_TOOLS.includes(request.tool as CartToolName)) {
    return { status: "rejected", message: DENIED_TOOL_MESSAGE };
  }

  switch (request.tool) {
    case "summarise_cart": {
      const items = request.cartItems ?? cartItems ?? [];
      let totalQuantity = 0;
      let total = 0;
      const lines: string[] = [];
      for (const line of items) {
        const product = products.find((candidate) => candidate.id === line.productId);
        if (!product) continue;
        const variant = product.variants.find((candidate) => candidate.id === line.variantId) ?? null;
        const price = variant?.price_ngn ?? product.price_ngn;
        totalQuantity += line.quantity;
        total += price * line.quantity;
        lines.push(
          `${line.quantity} × ${product.name}${variant?.label ? ` (${variant.label})` : ""} — ${formatPrice(price)} each`,
        );
      }
      if (!lines.length) {
        return {
          status: "summary",
          message: "Your cart is empty right now. Want me to find something for you?",
        };
      }
      return {
        status: "summary",
        message: `Your cart has ${totalQuantity} item${totalQuantity === 1 ? "" : "s"} across ${lines.length} line${lines.length === 1 ? "" : "s"}:\n${lines.join("\n")}\nTotal: ${formatPrice(total)} (delivery is calculated at checkout). When you're ready, open the cart and check out yourself — I can't do that part.`,
      };
    }
    case "add_to_cart": {
      const product =
        findProduct(products, request.productQuery) ?? (request.productQuery ? undefined : products[0]);
      if (!product) {
        return {
          status: "rejected",
          message: "I couldn't find that product in our catalogue — tell me the name and I'll look again.",
        };
      }
      const { variant, missing } = findVariant(product, request.variantOptions);
      const requestedKeys = new Set(
        Object.keys(request.variantOptions ?? {}).map((key) => key.trim().toLowerCase()),
      );
      const requiredKeys = variant ? Object.keys(variant.options ?? {}) : missing;
      const missingRequestedKeys = requiredKeys.filter((key) => !requestedKeys.has(key.toLowerCase()));
      if (product.variants.length && missingRequestedKeys.length) {
        return {
          status: "variant_required",
          message: `The ${product.name} has options — which ${missingRequestedKeys.join(" and ")} would you like?`,
        };
      }
      if (product.variantsUnverified) {
        return {
          status: "rejected",
          message: `I couldn't verify the options for ${product.name}. Please choose them on the product page.`,
        };
      }
      if (!variant) {
        return {
          status: "variant_required",
          message: `I couldn't match that ${missing.join("/")} option for the ${product.name}. Which variant would you like?`,
        };
      }
      if (productIsPreorder(product) && !productCanPreorder(product)) {
        return {
          status: "rejected",
          message: `The ${product.name} pre-order is currently unavailable. Please check back soon.`,
        };
      }
      if (!isPurchasable(product, variant)) {
        return {
          status: "rejected",
          message: `The ${product.name}${variant.label ? ` (${variant.label})` : ""} is out of stock right now. Want to see similar products?`,
        };
      }
      const quantity = request.quantity ?? 1;
      const price = variant.price_ngn ?? product.price_ngn;
      return {
        status: "confirmation_required",
        action: {
          type: "add",
          productId: product.id,
          variantId: variant.id ?? null,
          quantity,
        },
        message: `Add ${quantity} × ${product.name}${variant.label ? ` (${variant.label})` : ""} — ${formatPrice(price)} each — to your cart? Say yes to confirm.`,
      };
    }
    case "remove_from_cart":
    case "update_cart_item": {
      const items = request.cartItems ?? cartItems ?? [];
      const product = findProduct(products, request.productQuery);
      const line = items.find((candidate) =>
        product ? candidate.productId === product.id : Boolean(request.productQuery),
      );
      if (!line) {
        return {
          status: "rejected",
          message: "I couldn't find that item in your cart. Ask me 'what's in my cart' and I'll list it.",
        };
      }
      const quantity = request.tool === "update_cart_item" ? (request.quantity ?? line.quantity) : 0;
      return {
        status: "confirmation_required",
        action: {
          type: request.tool === "update_cart_item" ? "update" : "remove",
          productId: line.productId,
          variantId: line.variantId,
          quantity,
        },
        message:
          request.tool === "update_cart_item"
            ? `Update that item to ${quantity} in your cart? Say yes to confirm.`
            : `Remove that item from your cart? Say yes to confirm.`,
      };
    }
    default:
      return { status: "rejected", message: DENIED_TOOL_MESSAGE };
  }
}

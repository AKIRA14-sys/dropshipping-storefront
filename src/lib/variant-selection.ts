import type { Product, ProductVariant } from "@/types/product";
import { productCanPreorder } from "@/lib/catalog-helpers";

/**
 * Variant selection engine.
 *
 * Products store selectable options on `product_variants.options`, a free-form
 * JSONB object such as `{ "colour": "Black", "size": "42" }`. One row per
 * purchasable combination: that row carries the SKU, stock and any price
 * override.
 *
 * Everything here is pure so the product page, quick view, cart and server
 * validation all reach the same conclusion about what is selectable.
 */

export type VariantOptions = Record<string, string>;

export interface VariantOptionGroup {
  /** Canonical lowercase key, e.g. "colour". Used for state lookups. */
  key: string;
  /** Human label, e.g. "Colour". */
  label: string;
  /** Original keys seen in the data that fold into this group. */
  aliases: string[];
  values: string[];
  /** True for colour-like groups, so the UI can render swatches. */
  isColour: boolean;
}

export type OptionValueState = "selected" | "available" | "unavailable";

export interface VariantSelection {
  variant: ProductVariant | null;
  /** Labels of the groups the customer still has to choose, in display order. */
  missing: string[];
  isComplete: boolean;
  /** True when every required choice is made and the combination is buyable. */
  canAdd: boolean;
  /** Customer-facing explanation when `canAdd` is false. Empty when it is true. */
  message: string;
}

/** Option keys that mean the same thing, folded together. */
const KEY_ALIASES: Record<string, string> = {
  color: "colour",
  colors: "colour",
  colours: "colour",
  colour: "colour",
  size: "size",
  sizes: "size",
  storage: "storage",
  capacity: "storage",
  memory: "storage",
  model: "model",
  style: "style",
  material: "material",
  finish: "finish",
  pattern: "pattern",
};

const NON_COLOUR_KEYS = new Set([
  "size",
  "storage",
  "model",
  "style",
  "material",
  "capacity",
  "quantity",
  "length",
  "width",
  "weight",
  "pack",
]);

const LABEL_OVERRIDES: Record<string, string> = {
  colour: "Colour",
  size: "Size",
  storage: "Storage",
  model: "Model",
  style: "Style",
  material: "Material",
  capacity: "Capacity",
  pack: "Pack Size",
};

export function normalizeOptionKey(key: string): string {
  const cleaned = key
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .replace(/\s+/g, " ");
  return KEY_ALIASES[cleaned] ?? cleaned;
}

export function prettyOptionLabel(key: string): string {
  const canonical = normalizeOptionKey(key);
  if (LABEL_OVERRIDES[canonical]) return LABEL_OVERRIDES[canonical];
  return canonical.replace(/\b\w/g, (character) => character.toUpperCase());
}

export function isColourKey(key: string): boolean {
  const canonical = normalizeOptionKey(key);
  return (
    canonical === "colour" ||
    canonical === "color" ||
    (!NON_COLOUR_KEYS.has(canonical) && canonical.includes("colour"))
  );
}

/** Case-insensitive option comparison — admin may type "black" or "Black". */
export function sameOptionValue(a: string | undefined, b: string | undefined): boolean {
  return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

function variantOptions(variant: ProductVariant): VariantOptions {
  const normalised: VariantOptions = {};
  for (const [rawKey, rawValue] of Object.entries(variant.options ?? {})) {
    const key = normalizeOptionKey(rawKey);
    const value = String(rawValue ?? "").trim();
    if (!key || !value) continue;
    normalised[key] = value;
  }
  return normalised;
}

function canBypassPhysicalStock(product: Product): boolean {
  // The mapper has already verified the Admin contract; this checks the fresh
  // per-product switch and estimate range without any global setting.
  // Checkout independently re-reads that switch and the fresh product row.
  return productCanPreorder(product);
}

/** Stock a variant genuinely offers, never negative. */
export function variantStock(variant: ProductVariant | null | undefined, product: Product): number {
  if (variant) return Math.max(0, Math.floor(variant.stock_quantity));
  return Math.max(0, Math.floor(product.stock_quantity));
}

export function variantPrice(variant: ProductVariant | null | undefined, product: Product): number {
  const override = variant?.price_ngn;
  return override === null || override === undefined ? product.price_ngn : override;
}

/**
 * Build the ordered list of option groups for a product.
 *
 * Products with no option keys on any variant expose a single group-less
 * "simple variants" case, handled by the UI, not here.
 */
export function buildOptionGroups(product: Product): VariantOptionGroup[] {
  const groups = new Map<string, VariantOptionGroup>();

  for (const variant of product.variants) {
    for (const [rawKey, rawValue] of Object.entries(variant.options ?? {})) {
      const value = String(rawValue ?? "").trim();
      if (!value) continue;
      const key = normalizeOptionKey(rawKey);
      if (!key) continue;
      const existing = groups.get(key);
      if (existing) {
        existing.aliases = [...new Set([...existing.aliases, rawKey])];
        if (!existing.values.some((candidate) => sameOptionValue(candidate, value))) {
          existing.values.push(value);
        }
      } else {
        groups.set(key, {
          key,
          label: prettyOptionLabel(key),
          aliases: [rawKey],
          values: [value],
          isColour: isColourKey(key),
        });
      }
    }
  }

  const defined = product.variant_options ?? [];

  const ordered = [...groups.values()].map((group) => {
    const definition = defined.find((option) => normalizeOptionKey(option.option_key) === group.key);
    // Admin-configured values lead, in the order they were entered; any value
    // that only exists on a variant is appended so nothing becomes unselectable.
    const mergedValues = definition?.option_values?.length
      ? [
          ...definition.option_values.filter((value) => group.values.some((v) => sameOptionValue(v, value))),
          ...group.values.filter(
            (value) => !definition.option_values.some((configured) => sameOptionValue(configured, value)),
          ),
        ]
      : group.values;

    return {
      ...group,
      label: definition?.option_label?.trim() || group.label,
      isColour: definition ? definition.display_as === "swatch" : group.isColour,
      displayOrder: definition?.display_order ?? 500,
      values: group.key === "size" ? sortSizes(mergedValues) : mergedValues,
    };
  });

  // Admin display_order decides the sequence; unknown groups fall after known ones.
  return ordered
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(({ displayOrder: _displayOrder, ...group }) => group);
}

const SIZE_ORDER = ["xxs", "xs", "s", "m", "l", "xl", "xxl", "xxxl", "2xl", "3xl", "4xl", "5xl"];

function sortSizes(values: string[]): string[] {
  return [...values].sort((a, b) => {
    const numericA = Number(a);
    const numericB = Number(b);
    if (!Number.isNaN(numericA) && !Number.isNaN(numericB)) return numericA - numericB;
    const letterA = SIZE_ORDER.indexOf(a.trim().toLowerCase());
    const letterB = SIZE_ORDER.indexOf(b.trim().toLowerCase());
    if (letterA !== -1 && letterB !== -1) return letterA - letterB;
    return a.localeCompare(b);
  });
}

/** Find the single variant matching every supplied option. */
export function findVariant(product: Product, options: VariantOptions): ProductVariant | null {
  const wanted = Object.entries(options)
    .map(([key, value]) => [normalizeOptionKey(key), value] as const)
    .filter(([, value]) => Boolean(value && value.trim()));
  if (!wanted.length) return null;

  return (
    product.variants.find((variant) => {
      const candidate = variantOptions(variant);
      // The variant must define every requested option and agree on the value.
      return wanted.every(([key, value]) => sameOptionValue(candidate[key], value));
    }) ?? null
  );
}

/**
 * Whether one value of one group can be picked right now.
 *
 * A value is "available" when some variant offers it together with the current
 * choices for *other* groups — so picking Black does not silently rule out a
 * size that only exists in White.
 */
export function optionValueState(
  product: Product,
  groupKey: string,
  value: string,
  options: VariantOptions,
): OptionValueState {
  const key = normalizeOptionKey(groupKey);
  if (sameOptionValue(options[key], value)) return "selected";

  const others = Object.entries(options).filter(
    ([otherKey, otherValue]) => normalizeOptionKey(otherKey) !== key && Boolean(otherValue),
  );

  const offered = product.variants.some((variant) => {
    const candidate = variantOptions(variant);
    if (!sameOptionValue(candidate[key], value)) return false;
    if (variant.stock_quantity <= 0 && !canBypassPhysicalStock(product)) return false;
    return others.every(([otherKey, otherValue]) =>
      sameOptionValue(candidate[normalizeOptionKey(otherKey)], otherValue),
    );
  });

  return offered ? "available" : "unavailable";
}

/**
 * Evaluate a selection against a product.
 *
 * This is the single source of truth for "may I add this to the cart?".
 */
export function evaluateSelection(product: Product, options: VariantOptions): VariantSelection {
  const groups = buildOptionGroups(product);

  // Product with no option groups at all.
  if (!groups.length) {
    if (!product.variants.length) {
      const canAdd = canBypassPhysicalStock(product) || product.stock_quantity > 0;
      return {
        variant: null,
        missing: [],
        isComplete: true,
        canAdd,
        message: canAdd ? "" : "This product is out of stock right now.",
      };
    }
    return {
      variant: null,
      missing: [],
      isComplete: false,
      canAdd: false,
      message: "Choose an option to continue.",
    };
  }

  const missing = groups.filter((group) => !options[group.key]?.trim()).map((group) => group.label);
  const variant = findVariant(product, options);

  if (missing.length) {
    return {
      variant,
      missing,
      isComplete: false,
      canAdd: false,
      message:
        missing.length === 1
          ? `Please select a ${missing[0].toLowerCase()} before adding to cart.`
          : `Please select ${listToSentence(missing.map((label) => label.toLowerCase()))} before adding to cart.`,
    };
  }

  if (!variant) {
    return {
      variant: null,
      missing: [],
      isComplete: true,
      canAdd: false,
      message: "That combination is not available. Please choose a different option.",
    };
  }

  if (variant.stock_quantity <= 0 && !canBypassPhysicalStock(product)) {
    return {
      variant,
      missing: [],
      isComplete: true,
      canAdd: false,
      message: "That combination is out of stock. Please choose a different option.",
    };
  }

  return { variant, missing: [], isComplete: true, canAdd: true, message: "" };
}

function listToSentence(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Human summary of a variant, e.g. "Black · 42". */
export function variantSummary(variant: ProductVariant): string {
  const values = Object.values(variant.options ?? {})
    .map((value) => String(value ?? "").trim())
    .filter(Boolean);
  if (values.length) return values.join(" · ");
  return variant.label?.trim() || "Selected option";
}

/** Display-only colour swatch hex for known names. Unknown names get a neutral chip. */
const COLOUR_HEX: Record<string, string> = {
  black: "#111827",
  white: "#ffffff",
  red: "#dc2626",
  blue: "#2563eb",
  navy: "#1e3a8a",
  "sky blue": "#38bdf8",
  green: "#16a34a",
  "dark green": "#14532d",
  yellow: "#eab308",
  orange: "#ea580c",
  purple: "#7c3aed",
  pink: "#ec4899",
  brown: "#8b5e3c",
  "dark brown": "#5b3a21",
  grey: "#6b7280",
  gray: "#6b7280",
  "light grey": "#d1d5db",
  silver: "#c0c0c0",
  gold: "#d4af37",
  beige: "#e8d3b0",
  cream: "#f8f1e3",
  khaki: "#bdb76b",
  maroon: "#7f1d1d",
  teal: "#0d9488",
  wine: "#722f37",
  rose: "#f43f5e",
  ash: "#b2b5be",
  charcoal: "#374151",
  multicolor: "linear-gradient(135deg,#ef4444,#f59e0b,#22c55e,#3b82f6)",
  "multi-colour": "linear-gradient(135deg,#ef4444,#f59e0b,#22c55e,#3b82f6)",
  transparent: "#e5e7eb",
};

export function colourSwatchStyle(value: string): { background: string; border: string } {
  const hex = COLOUR_HEX[value.trim().toLowerCase()];
  if (!hex) return { background: "#e5e7eb", border: "1px solid #9ca3af" };
  if (hex.startsWith("linear-gradient")) return { background: hex, border: "1px solid #9ca3af" };
  // Light swatches need a visible ring against a white card.
  const light = ["#ffffff", "#f8f1e3", "#e8d3b0", "#d1d5db", "#c0c0c0"].includes(hex);
  return { background: hex, border: light ? "1px solid #9ca3af" : "1px solid rgba(0,0,0,0.18)" };
}

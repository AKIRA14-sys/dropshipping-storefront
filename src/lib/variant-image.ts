import type { ProductImage } from "@/types/product";

/**
 * Automatic colour-variant image switching (Stage 1, Part 4D).
 *
 * The catalog model has no variant→image foreign key: `product_images` hangs
 * off the product and `product_variants.options` is a plain text map. So the
 * only *genuine* correspondence that can exist is the one the crawler already
 * writes into image alt text (e.g. an image whose alt text names "Red" while
 * the product has a Red colour option).
 *
 * `matchColourImage` detects that correspondence conservatively. When the data
 * does not genuinely link a colour to an image it returns `null` and the
 * gallery simply keeps its current photo — we never fabricate imagery, never
 * apply CSS colour filters, and never invent variants. Size selection and
 * stock validation are untouched (they live in variant-selection.ts).
 */

/** Window event used by the purchase panel → gallery bridge. */
export const VARIANT_COLOUR_CHANGE_EVENT = "storefront:variant-colour-change";

export interface VariantColourChangeDetail {
  /** The chosen colour value, e.g. "Midnight Black". */
  colourValue: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-word match so "Red" never matches "Reducer" or "bored". */
function containsWord(haystack: string, needle: string): boolean {
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`, "iu");
  return pattern.test(haystack);
}

/**
 * Returns the gallery index whose image genuinely depicts the chosen colour,
 * or `null` when no image corresponds (the caller must then change nothing).
 *
 * Detection rules, all required:
 *  1. The colour value appears as a whole word in the image alt text.
 *  2. If the colour value also appears in the product name (e.g. a product
 *     called "Red Sneakers"), images whose alt text merely repeats the product
 *     name are generic shots and do NOT count — every image would match.
 *  3. With several genuine matches the earliest `sort_order` wins.
 */
export function matchColourImage(
  images: ProductImage[],
  colourValue: string | null | undefined,
  productName = "",
): number | null {
  const value = (colourValue ?? "").trim().toLowerCase();
  if (!value || images.length === 0) return null;

  const productMentionsColour = containsWord(productName.toLowerCase(), value);
  const namePhrase = productName.trim().toLowerCase();

  const ordered = images
    .map((image, index) => ({ image, index }))
    .sort((a, b) => a.image.sort_order - b.image.sort_order || a.index - b.index);

  for (const { image, index } of ordered) {
    const alt = (image.alt_text ?? "").toLowerCase();
    if (!containsWord(alt, value)) continue;
    // A generic alt text (= the product name) proves nothing about the colour
    // even if the product name itself carries the colour word.
    if (productMentionsColour && alt.includes(namePhrase) && images.length > 1) {
      const genericOnly = containsWord(alt.replace(namePhrase, " "), value) === false;
      if (genericOnly) continue;
    }
    return index;
  }
  return null;
}

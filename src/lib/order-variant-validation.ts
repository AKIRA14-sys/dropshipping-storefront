import type { SupabaseClient } from "@supabase/supabase-js";

export interface ValidatedLine {
  product_id: string;
  variant_id: string | null;
  quantity: number;
  product_name: string;
  variant_label: string | null;
  sku: string | null;
  unit_price_ngn: number;
  line_total_ngn: number;
}

export interface VariantValidationFailure {
  /** Customer-facing message naming the product and what is wrong. */
  error: string;
  /** Machine-readable reason so the client can react (e.g. clear the cart). */
  code:
    | "product_unavailable"
    | "missing_variant"
    | "variant_invalid"
    | "variant_inactive"
    | "insufficient_stock"
    | "price_changed"
    | "currency_unsupported";
  productId: string;
  variantId: string | null;
}

export type VariantValidationResult =
  | { ok: true; lines: ValidatedLine[]; subtotalNgn: number }
  | { ok: false; failure: VariantValidationFailure };

interface RawProductRow {
  id: string;
  name: string;
  price_ngn: number | string;
  currency_code: string | null;
  stock_quantity: number | null;
  active: boolean | null;
  categories?: { active: boolean | null } | { active: boolean | null }[] | null;
  product_variants?:
    | {
        id: string;
        label: string | null;
        sku: string | null;
        options: Record<string, unknown> | null;
        price_ngn: number | string | null;
        stock_quantity: number | null;
        active: boolean | null;
      }[]
    | null;
}

function optionSummary(options: Record<string, unknown> | null | undefined, fallback: string | null): string {
  const values = Object.values(options ?? {})
    .map((value) => String(value ?? "").trim())
    .filter(Boolean);
  if (values.length) return values.join(" · ");
  return fallback?.trim() || "Selected option";
}

function categoryActive(row: RawProductRow): boolean {
  const relation = Array.isArray(row.categories) ? row.categories[0] : row.categories;
  return relation?.active === true;
}

/**
 * Re-validate every cart line against the live catalogue before an order or a
 * payment is created.
 *
 * The SQL RPC applies the same rules, but it can only raise a generic message.
 * This layer exists so a shopper who left a size unselected, or picked a
 * combination that sold out meanwhile, gets told exactly which product and
 * which option is the problem — and so no order row is written first.
 *
 * Rules enforced here:
 *  - the product must exist, be active and have an active category
 *  - currency must be NGN
 *  - a product with any active variant requires a variant id
 *  - the variant must belong to the product and be active
 *  - quantity must not exceed that variant's stock (or product stock when the
 *    product has no variants)
 *
 * Prices are read from the database, never from the request.
 */
export async function validateOrderLines(
  admin: SupabaseClient,
  items: { product_id: string; variant_id: string | null; quantity: number }[],
  options?: {
    /**
     * Products whose lines are not limited by local stock: valid pre-order items
     * (ordered from the supplier after payment). The caller builds this set from
     * the database's fulfilment truth; it is empty on the legacy schema.
     */
    stockExemptProductIds?: ReadonlySet<string>;
  },
): Promise<VariantValidationResult> {
  const stockExempt = (productId: string) => options?.stockExemptProductIds?.has(productId) === true;
  const productIds = [...new Set(items.map((item) => item.product_id))];

  const { data, error } = await admin
    .from("products")
    .select(
      "id, name, price_ngn, currency_code, stock_quantity, active, categories(active), product_variants(id, label, sku, options, price_ngn, stock_quantity, active)",
    )
    .in("id", productIds);

  if (error || !data) {
    return {
      ok: false,
      failure: {
        error: "We could not check your cart right now. Please try again in a moment.",
        code: "product_unavailable",
        productId: productIds[0] ?? "",
        variantId: null,
      },
    };
  }

  const products = new Map<string, RawProductRow>();
  for (const row of data as unknown as RawProductRow[]) products.set(String(row.id), row);

  const lines: ValidatedLine[] = [];
  let subtotalNgn = 0;

  for (const item of items) {
    const product = products.get(item.product_id);
    if (!product || product.active !== true || !categoryActive(product)) {
      return {
        ok: false,
        failure: {
          error: "One of the products in your bag is no longer available. Please remove it and try again.",
          code: "product_unavailable",
          productId: item.product_id,
          variantId: item.variant_id,
        },
      };
    }

    if (String(product.currency_code ?? "NGN").toUpperCase() !== "NGN") {
      return {
        ok: false,
        failure: {
          error: `${product.name} is not available for checkout right now.`,
          code: "currency_unsupported",
          productId: item.product_id,
          variantId: item.variant_id,
        },
      };
    }

    const activeVariants = (product.product_variants ?? []).filter((variant) => variant.active === true);

    if (!item.variant_id && activeVariants.length > 0) {
      return {
        ok: false,
        failure: {
          error: `Please choose the available options for ${product.name} before checking out.`,
          code: "missing_variant",
          productId: item.product_id,
          variantId: null,
        },
      };
    }

    if (!item.variant_id) {
      const stock = Number(product.stock_quantity ?? 0);
      if (!stockExempt(item.product_id) && stock < item.quantity) {
        return {
          ok: false,
          failure: {
            error:
              stock <= 0
                ? `${product.name} is out of stock right now. Please remove it from your bag.`
                : `Only ${stock} of ${product.name} left. Please reduce the quantity.`,
            code: "insufficient_stock",
            productId: item.product_id,
            variantId: null,
          },
        };
      }
      const unitPrice = Number(product.price_ngn);
      lines.push({
        product_id: item.product_id,
        variant_id: null,
        quantity: item.quantity,
        product_name: product.name,
        variant_label: null,
        sku: null,
        unit_price_ngn: unitPrice,
        line_total_ngn: unitPrice * item.quantity,
      });
      subtotalNgn += unitPrice * item.quantity;
      continue;
    }

    const variant = (product.product_variants ?? []).find((candidate) => candidate.id === item.variant_id);
    if (!variant) {
      return {
        ok: false,
        failure: {
          error: `The selected option for ${product.name} is no longer available. Please choose again.`,
          code: "variant_invalid",
          productId: item.product_id,
          variantId: item.variant_id,
        },
      };
    }
    if (variant.active !== true) {
      return {
        ok: false,
        failure: {
          error: `The selected option for ${product.name} is no longer sold. Please choose a different one.`,
          code: "variant_inactive",
          productId: item.product_id,
          variantId: item.variant_id,
        },
      };
    }

    const variantStock = Number(variant.stock_quantity ?? 0);
    const summary = optionSummary(variant.options, variant.label);
    if (!stockExempt(item.product_id) && variantStock < item.quantity) {
      return {
        ok: false,
        failure: {
          error:
            variantStock <= 0
              ? `${product.name} (${summary}) just sold out. Please choose another option.`
              : `Only ${variantStock} left of ${product.name} (${summary}). Please reduce the quantity.`,
          code: "insufficient_stock",
          productId: item.product_id,
          variantId: item.variant_id,
        },
      };
    }

    // Variant price overrides the product price when present.
    const unitPrice =
      variant.price_ngn === null || variant.price_ngn === undefined
        ? Number(product.price_ngn)
        : Number(variant.price_ngn);
    lines.push({
      product_id: item.product_id,
      variant_id: item.variant_id,
      quantity: item.quantity,
      product_name: product.name,
      variant_label: summary,
      sku: variant.sku ?? null,
      unit_price_ngn: unitPrice,
      line_total_ngn: unitPrice * item.quantity,
    });
    subtotalNgn += unitPrice * item.quantity;
  }

  return { ok: true, lines, subtotalNgn };
}

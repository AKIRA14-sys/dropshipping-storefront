import type { CartLine } from "@/types/cart";
import type { Product } from "@/types/product";
import { prettyOptionLabel, variantSummary } from "@/lib/variant-selection";
import { productCanPreorder, productIsPreorder } from "@/lib/catalog-helpers";

export interface StoredCartRow {
  productId: string;
  variantId: string | null;
  quantity: number;
}

export const CART_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function linePrice(line: CartLine): number {
  const variant = line.variantId
    ? line.product.variants.find((item) => item.id === line.variantId)
    : undefined;
  return variant?.price_ngn ?? line.product.price_ngn;
}

export function lineAvailableStock(line: CartLine): number {
  // Valid pre-order lines are not limited by physical stock; the standard
  // 20-unit cart cap still applies. Invalid pre-orders have no available stock.
  if (productIsPreorder(line.product)) return productCanPreorder(line.product) ? 20 : 0;
  const variant = line.variantId
    ? line.product.variants.find((item) => item.id === line.variantId)
    : undefined;
  return variant?.stock_quantity ?? line.product.stock_quantity;
}

export function cartRowKey(row: StoredCartRow): string {
  return `${row.productId}:${row.variantId ?? "default"}`;
}

export function mergeCartRows(...groups: StoredCartRow[][]): StoredCartRow[] {
  const merged = new Map<string, StoredCartRow>();
  for (const row of groups.flat()) {
    const key = cartRowKey(row);
    const current = merged.get(key);
    merged.set(key, {
      ...row,
      quantity: Math.min(20, (current?.quantity ?? 0) + row.quantity),
    });
  }
  return [...merged.values()];
}

export function mergeCartMirrors(...groups: StoredCartRow[][]): StoredCartRow[] {
  const merged = new Map<string, StoredCartRow>();
  for (const row of groups.flat()) {
    const key = cartRowKey(row);
    const current = merged.get(key);
    merged.set(key, { ...row, quantity: Math.max(current?.quantity ?? 0, row.quantity) });
  }
  return [...merged.values()];
}

export function parseStoredCartRows(rawJson: string | null): { rows: StoredCartRow[]; valid: boolean } {
  try {
    const parsed: unknown = JSON.parse(rawJson || "[]");
    if (!Array.isArray(parsed)) return { rows: [], valid: false };
    const rows: StoredCartRow[] = [];
    for (const value of parsed) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (typeof row.productId !== "string" || !CART_UUID_PATTERN.test(row.productId)) continue;
      if (
        row.variantId !== null &&
        row.variantId !== undefined &&
        (typeof row.variantId !== "string" || !CART_UUID_PATTERN.test(row.variantId))
      ) {
        continue;
      }
      if (!Number.isInteger(row.quantity) || Number(row.quantity) < 1 || Number(row.quantity) > 20) continue;
      rows.push({
        productId: row.productId,
        variantId: typeof row.variantId === "string" ? row.variantId : null,
        quantity: Number(row.quantity),
      });
    }
    return { rows: mergeCartRows(rows), valid: true };
  } catch {
    return { rows: [], valid: false };
  }
}

export function materializeCartLines(rows: StoredCartRow[], products: Product[]) {
  const productMap = new Map(products.map((product) => [product.id, product]));
  const lines: CartLine[] = [];
  let removedCount = 0;
  let adjustedCount = 0;
  for (const row of rows) {
    const product = productMap.get(row.productId);
    const variant = row.variantId
      ? product?.variants.find((candidate) => candidate.id === row.variantId)
      : undefined;
    if (!product || (row.variantId && !variant) || (product.variants.length > 0 && !variant)) {
      removedCount += 1;
      continue;
    }
    // Unpublished/disabled/blocked lines can never be purchased. Pre-order
    // configuration is re-derived from the fresh product, never persisted in
    // localStorage, so a refresh cannot preserve a stale enable flag.
    const preOrderLine = productIsPreorder(product);
    if (
      product.variantsUnverified ||
      (preOrderLine && !productCanPreorder(product))
    ) {
      removedCount += 1;
      continue;
    }
    const stock = variant?.stock_quantity ?? product.stock_quantity;
    if (!preOrderLine && stock <= 0) {
      removedCount += 1;
      continue;
    }
    const quantity = Math.min(row.quantity, 20, preOrderLine ? 20 : stock);
    if (quantity < row.quantity) adjustedCount += 1;
    // Prefer the option values over the admin-entered label: the values are what
    // the customer actually clicked, and they survive label edits in Admin.
    const optionLabel = variant ? variantSummary(variant) || variant.label || "Selected option" : null;
    const options = variant
      ? Object.entries(variant.options ?? {})
          .map(([key, value]) => ({ label: prettyOptionLabel(key), value: String(value) }))
          .filter((entry) => entry.value.trim())
      : [];
    lines.push({
      product,
      quantity,
      variantId: variant?.id ?? null,
      variantKey: variant?.id ?? "default",
      variantLabel: optionLabel,
      options,
    });
  }
  return { lines, removedCount, adjustedCount };
}

export function rowsFromCartLines(lines: CartLine[]): StoredCartRow[] {
  return lines.map((line) => ({
    productId: line.product.id,
    variantId: line.variantId,
    quantity: line.quantity,
  }));
}

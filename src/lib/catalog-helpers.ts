import type { Product } from "@/types/product";

export function productHasStock(product: Product): boolean {
  // Pre-order items are ordered from overseas after payment: physical stock of
  // 0 does not make them unavailable, but a blocked configuration does.
  if (product.fulfilment?.type === "PRE_ORDER") return !product.preOrderBlocked;
  return product.variants.length
    ? product.variants.some((variant) => variant.stock_quantity > 0)
    : product.stock_quantity > 0;
}

export function productActualPrices(product: Product): number[] {
  return product.variants.length
    ? product.variants.map((variant) => variant.price_ngn ?? product.price_ngn)
    : [product.price_ngn];
}

export function productDisplayPrice(product: Product): number {
  return Math.min(...productActualPrices(product));
}

export function productCompareAtPrice(product: Product): number | null {
  const compare = product.compare_at_price_ngn;
  if (compare === null || compare === undefined) return null;
  const display = productDisplayPrice(product);
  if (compare <= display) return null;
  if (product.variants.length === 0) return compare;
  const hasDiscountedVariant = product.variants.some(
    (variant) => (variant.price_ngn ?? product.price_ngn) < compare,
  );
  return hasDiscountedVariant ? compare : null;
}

export function isProductOnSale(product: Product): boolean {
  return productCompareAtPrice(product) !== null;
}

export function uniqueDepartmentSpotlight(bestSellers: Product[], featured: Product[], limit = 8): Product[] {
  const source = bestSellers.length ? [...bestSellers, ...featured] : featured;
  const deduplicated: Product[] = [];
  const seenProducts = new Set<string>();
  for (const product of source) {
    if (seenProducts.has(product.id)) continue;
    seenProducts.add(product.id);
    deduplicated.push(product);
  }

  const seenDepartments = new Set<string>();
  const diverse: Product[] = [];
  const remainder: Product[] = [];
  for (const product of deduplicated) {
    if (!seenDepartments.has(product.category_slug)) {
      seenDepartments.add(product.category_slug);
      diverse.push(product);
    } else {
      remainder.push(product);
    }
  }

  return [...diverse, ...remainder].slice(0, limit);
}

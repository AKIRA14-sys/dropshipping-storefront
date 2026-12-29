/**
 * Server-side NEXTVO catalogue search service (Part 4).
 *
 * Runs over the full published catalogue the API already loads (never on the
 * customer's device), supports multi-keyword relevance ranking, filters,
 * sorting, pagination with accurate totals, variant-aware matching, and the
 * catalogue's real availability rules. Blocked pre-order items are never
 * returned. No external search of any kind is involved - this searches only
 * the real NEXTVO product database content.
 */
import type { Product } from "@/types/product";
import {
  productCanPreorder,
  productDisplayPrice,
  productHasStock,
  productIsPreorder,
} from "@/lib/catalog-helpers";

export interface CatalogSearchFilters {
  /** Category or subcategory slug. */
  category?: string;
  brand?: string;
  minPriceNgn?: number;
  maxPriceNgn?: number;
  /** true = only purchasable items (in stock or valid pre-order). */
  inStock?: boolean;
  /** true = only pre-order items, false = only in-stock items. */
  preOrder?: boolean;
  colours?: string[];
  sizes?: string[];
}

export type CatalogSearchSort = "relevance" | "price_asc" | "price_desc" | "newest";

export interface CatalogSearchRequest {
  query?: string;
  filters?: CatalogSearchFilters;
  sort?: CatalogSearchSort;
  /** 1-based. */
  page?: number;
  pageSize?: number;
  /** Already-seen product ids ("show more" never repeats a product). */
  excludeIds?: string[];
}

export interface CatalogSearchHit {
  product: Product;
  score: number;
  matchedTerms: string[];
}

export interface CatalogSearchResult {
  hits: CatalogSearchHit[];
  /** Accurate count of every match left after filters and exclusions. */
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

const MAX_PAGE_SIZE = 24;
const DEFAULT_PAGE_SIZE = 6;

function parseTerms(query: string | undefined): string[] {
  if (!query) return [];
  return query
    .toLowerCase()
    .replace(/[^a-z0-9₦\s]/g, " ")
    .split(/\s+/)
    .filter((term) => term.length >= 2)
    .slice(0, 12);
}

function productPrices(product: Product): number[] {
  const prices = [productDisplayPrice(product)];
  for (const variant of product.variants) {
    if (typeof variant.price_ngn === "number") prices.push(variant.price_ngn);
  }
  return prices;
}

function optionValues(product: Product, keyPattern: RegExp): string[] {
  const values: string[] = [];
  for (const variant of product.variants) {
    for (const [key, value] of Object.entries(variant.options ?? {})) {
      if (keyPattern.test(key)) values.push(String(value).toLowerCase());
    }
  }
  return values;
}

function matchesFilters(product: Product, filters: CatalogSearchFilters | undefined): boolean {
  if (!filters) return true;
  if (filters.category) {
    const wanted = filters.category.toLowerCase();
    const slugs = [product.category_slug, product.subcategory_slug ?? ""].map((slug) => slug.toLowerCase());
    if (!slugs.includes(wanted)) return false;
  }
  if (filters.brand && (product.brand ?? "").toLowerCase() !== filters.brand.toLowerCase()) return false;
  const prices = productPrices(product);
  if (typeof filters.minPriceNgn === "number" && !prices.some((price) => price >= filters.minPriceNgn!)) {
    return false;
  }
  if (typeof filters.maxPriceNgn === "number" && !prices.some((price) => price <= filters.maxPriceNgn!)) {
    return false;
  }
  if (filters.inStock === true && !productHasStock(product)) return false;
  if (filters.inStock === false && productHasStock(product)) return false;
  const isPreOrder = productIsPreorder(product);
  if (filters.preOrder === true && !isPreOrder) return false;
  if (filters.preOrder === false && isPreOrder) return false;
  if (filters.colours?.length) {
    const values = optionValues(product, /colou?r/i);
    if (!filters.colours.some((colour) => values.includes(colour.toLowerCase()))) return false;
  }
  if (filters.sizes?.length) {
    const values = optionValues(product, /size/i);
    if (!filters.sizes.some((size) => values.includes(size.toLowerCase()))) return false;
  }
  return true;
}

function haystacks(product: Product) {
  return {
    name: product.name.toLowerCase(),
    brand: (product.brand ?? "").toLowerCase(),
    category: `${product.category_name} ${product.subcategory_name ?? ""}`.toLowerCase(),
    terms: (product.search_terms ?? []).join(" ").toLowerCase(),
    details: [
      product.description ?? "",
      String(product.attributes?.short_description ?? ""),
      ...(Array.isArray(product.attributes?.key_features)
        ? (product.attributes.key_features as unknown[]).map(String)
        : []),
    ]
      .join(" ")
      .toLowerCase(),
    variants: product.variants
      .map((variant) => `${variant.label ?? ""} ${Object.values(variant.options ?? {}).join(" ")}`)
      .join(" ")
      .toLowerCase(),
  };
}

function scoreProduct(product: Product, terms: string[]): { score: number; matchedTerms: string[] } {
  const hay = haystacks(product);
  let score = 0;
  const matchedTerms: string[] = [];
  for (const term of terms) {
    let termScore = 0;
    if (hay.name.includes(term)) termScore += 6;
    if (hay.brand.includes(term)) termScore += 4;
    if (hay.category.includes(term)) termScore += 3;
    if (hay.terms.includes(term)) termScore += 3;
    if (hay.details.includes(term)) termScore += 2;
    if (hay.variants.includes(term)) termScore += 1;
    if (termScore > 0) {
      matchedTerms.push(term);
      score += termScore;
    }
  }
  // Multi-keyword relevance: every additional matched term strengthens the hit.
  if (matchedTerms.length > 1) score += matchedTerms.length * 2;
  return { score, matchedTerms };
}

export function searchCatalog(products: Product[], request: CatalogSearchRequest): CatalogSearchResult {
  const terms = parseTerms(request.query);
  const excluded = new Set(request.excludeIds ?? []);
  const page = Math.max(1, Math.floor(request.page ?? 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(request.pageSize ?? DEFAULT_PAGE_SIZE)));

  const scored: CatalogSearchHit[] = [];
  for (const product of products) {
    // Blocked pre-order configurations are never recommendable.
    if (productIsPreorder(product) && !productCanPreorder(product)) continue;
    if (excluded.has(product.id)) continue;
    if (!matchesFilters(product, request.filters)) continue;
    const { score, matchedTerms } = terms.length
      ? scoreProduct(product, terms)
      : { score: 0, matchedTerms: [] as string[] };
    if (terms.length && score <= 0) continue;
    scored.push({ product, score, matchedTerms });
  }

  const sort = request.sort ?? "relevance";
  scored.sort((a, b) => {
    switch (sort) {
      case "price_asc":
        return productDisplayPrice(a.product) - productDisplayPrice(b.product);
      case "price_desc":
        return productDisplayPrice(b.product) - productDisplayPrice(a.product);
      case "newest":
        return new Date(b.product.created_at).getTime() - new Date(a.product.created_at).getTime();
      default:
        return b.score - a.score || productDisplayPrice(a.product) - productDisplayPrice(b.product);
    }
  });

  const total = scored.length;
  const start = (page - 1) * pageSize;
  return {
    hits: scored.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    hasMore: start + pageSize < total,
  };
}

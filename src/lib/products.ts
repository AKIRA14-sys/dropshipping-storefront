import { cache } from "react";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { isCategorySlug } from "@/data/categories";
import { isProductOnSale } from "@/lib/catalog-helpers";
import { mapProduct } from "@/lib/product-mapper";
import type { Product } from "@/types/product";

export { mapProduct };
export type CatalogState = "not-configured" | "unavailable" | "empty" | "ready";
export interface CatalogResult {
  state: CatalogState;
  products: Product[];
}

/**
 * Variant option groups come from migration 012 and are optional: if that
 * migration has not been applied the embed errors out and we silently retry
 * without it, so the storefront keeps working on older databases.
 */
const VARIANT_OPTIONS_EMBED =
  ", product_variant_options(option_key,option_label,display_as,display_order,is_required,option_values,active)";

const PRODUCT_SELECT =
  "id, category_id, subcategory_id, slug, name, description, brand, price_ngn, compare_at_price_ngn, currency_code, image_url, stock_quantity, featured, is_new_arrival, active, attributes, search_terms, created_at, categories!inner(slug,name,active), subcategories(slug,name,active), product_images(id,image_url,alt_text,sort_order), product_variants(id,label,sku,options,price_ngn,stock_quantity,active)" +
  VARIANT_OPTIONS_EMBED;

const PRODUCT_SELECT_LEGACY = PRODUCT_SELECT.replace(VARIANT_OPTIONS_EMBED, "");

let variantOptionsSupported: boolean | null = null;

/**
 * Runs a catalog query, transparently dropping the migration-012 embed once if
 * the database predates it. The result is cached for the process lifetime.
 */
export async function selectWithVariantOptions<T>(
  run: (select: string) => PromiseLike<{ data: T | null; error: { message?: string; code?: string } | null }>,
): Promise<{ data: T | null; error: { message?: string; code?: string } | null }> {
  if (variantOptionsSupported !== false) {
    const first = await run(PRODUCT_SELECT);
    if (!first.error) {
      variantOptionsSupported = true;
      return first;
    }
    if (!/product_variant_options/i.test(first.error.message ?? "")) return first;
    variantOptionsSupported = false;
  }
  return run(PRODUCT_SELECT_LEGACY);
}

const CATALOG_PAGE_SIZE = 500;
const CATALOG_MAX_ITEMS = 5000;

function mapRows(rows: unknown[]): Product[] {
  return rows
    .map((row) => mapProduct(row as Record<string, unknown>))
    .filter((row): row is Product => Boolean(row));
}

async function queryProductsByIds(ids: string[]): Promise<{ products: Product[]; failed: boolean }> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], failed: !isSupabaseConfigured() };
  if (!ids.length) return { products: [], failed: false };
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("active", true)
    .in("id", ids)
    .order("created_at", { ascending: false })
    .limit(ids.length);
  if (error || !data) {
    if (error) console.error("Live catalog ID query failed", error.code || "unknown");
    return { products: [], failed: true };
  }
  return { products: mapRows(data), failed: false };
}

async function queryAllActiveProducts(
  categorySlug?: string,
): Promise<{ products: Product[]; failed: boolean }> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], failed: !isSupabaseConfigured() };

  const collected: Product[] = [];
  for (let offset = 0; offset < CATALOG_MAX_ITEMS; offset += CATALOG_PAGE_SIZE) {
    let query = supabase
      .from("products")
      .select(PRODUCT_SELECT)
      .eq("active", true)
      .eq("categories.active", true);
    if (categorySlug) query = query.eq("categories.slug", categorySlug);

    const { data, error } = await query
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(offset, offset + CATALOG_PAGE_SIZE - 1);

    if (error || !data) {
      if (error) console.error("Live catalog query failed", error.code || "unknown");
      return { products: [], failed: true };
    }

    collected.push(...mapRows(data));
    if (data.length < CATALOG_PAGE_SIZE) break;
  }

  return { products: collected, failed: false };
}

export const getCatalog = cache(async (): Promise<CatalogResult> => {
  if (!isSupabaseConfigured()) return { state: "not-configured", products: [] };
  const result = await queryAllActiveProducts();
  if (result.failed) return { state: "unavailable", products: [] };
  return { state: result.products.length ? "ready" : "empty", products: result.products };
});

export const getCatalogState = cache(async (): Promise<CatalogState> => {
  if (!isSupabaseConfigured()) return "not-configured";
  const supabase = getSupabaseServerClient();
  if (!supabase) return "unavailable";
  const { data, error } = await supabase
    .from("products")
    .select("id, categories!inner(slug, active)")
    .eq("active", true)
    .eq("categories.active", true)
    .limit(1);
  if (error || !data) {
    if (error) console.error("Catalog status check failed", error.code || "unknown");
    return "unavailable";
  }
  return data.length ? "ready" : "empty";
});

export async function getProducts(): Promise<Product[]> {
  return (await getCatalog()).products;
}

export async function getProductsByIds(ids: string[]): Promise<Product[] | null> {
  if (!isSupabaseConfigured()) return null;
  const uniqueIds = Array.from(new Set(ids)).slice(0, 100);
  if (!uniqueIds.length) return [];
  const result = await queryProductsByIds(uniqueIds);
  return result.failed ? null : result.products;
}

export const getProductBySlug = cache(async (slug: string): Promise<Product | undefined> => {
  const supabase = getSupabaseServerClient();
  if (!supabase || !slug.trim()) return undefined;
  // The select string is dynamic, so Supabase's generated types cannot infer the
  // row shape — cast at the boundary and let mapProduct do the real narrowing.
  const query = (select: string) =>
    supabase
      .from("products")
      .select(select)
      .eq("active", true)
      .eq("categories.active", true)
      .eq("slug", slug.trim())
      .maybeSingle() as unknown as PromiseLike<{
      data: Record<string, unknown> | null;
      error: { message?: string; code?: string } | null;
    }>;
  const { data, error } = await selectWithVariantOptions<Record<string, unknown>>(query);
  if (error || !data) {
    if (error) console.error("Product slug lookup failed", error.code || "unknown");
    return undefined;
  }
  return mapProduct(data as Record<string, unknown>) ?? undefined;
});

export const getRelatedProducts = cache(
  async (categoryId: string, excludeProductId: string, limit = 4): Promise<Product[]> => {
    const supabase = getSupabaseServerClient();
    if (!supabase || !categoryId) return [];
    const { data, error } = await supabase
      .from("products")
      .select(PRODUCT_SELECT)
      .eq("active", true)
      .eq("categories.active", true)
      .eq("category_id", categoryId)
      .neq("id", excludeProductId)
      .order("featured", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return mapRows(data).slice(0, limit);
  },
);

export const getFeaturedProducts = cache(async (limit = 8): Promise<Product[]> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("active", true)
    .eq("categories.active", true)
    .eq("featured", true)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return mapRows(data).slice(0, limit);
});

export const getNewArrivals = cache(async (limit = 24): Promise<Product[]> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("active", true)
    .eq("categories.active", true)
    .eq("is_new_arrival", true)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return mapRows(data).slice(0, limit);
});

export const getOfferProducts = cache(async (limit = 200): Promise<Product[]> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("active", true)
    .eq("categories.active", true)
    .not("compare_at_price_ngn", "is", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return mapRows(data).filter(isProductOnSale);
});

export const searchCatalogProducts = cache(async (query: string, limit = 100): Promise<Product[] | null> => {
  const supabase = getSupabaseServerClient();
  const trimmed = query.trim();
  if (!supabase || !trimmed) return null;
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("active", true)
    .eq("categories.active", true)
    .textSearch("search_document", trimmed, { type: "websearch", config: "simple" })
    .limit(limit);
  if (error || !data) return null;
  return mapRows(data);
});

export async function getPromotions() {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("store_promotions")
    .select("id,title,description,image_url,cta_label,cta_url,starts_at,ends_at")
    .eq("active", true)
    .order("display_order");
  if (error || !data) return [];
  return data.filter(
    (item) => (!item.starts_at || item.starts_at <= now) && (!item.ends_at || item.ends_at >= now),
  );
}

export const getBestSellers = cache(async (limit = 8): Promise<Product[]> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("get_public_bestseller_counts", { p_limit: limit });
  if (error || !data?.length) return [];
  const rows = data as { product_id: string; paid_units: number }[];
  const sales = new Map<string, number>(rows.map((item) => [item.product_id, Number(item.paid_units)]));
  const fetched = await getProductsByIds([...sales.keys()]);
  if (!fetched) return [];
  return fetched
    .filter((product) => sales.has(product.id))
    .map((product) => ({ ...product, paid_units_sold: sales.get(product.id) }))
    .sort((a, b) => (b.paid_units_sold ?? 0) - (a.paid_units_sold ?? 0))
    .slice(0, limit);
});

export interface SitemapProductEntry {
  slug: string;
  lastModified: string;
}

export async function getSitemapProducts(): Promise<SitemapProductEntry[]> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const entries: SitemapProductEntry[] = [];

  for (let offset = 0; offset < CATALOG_MAX_ITEMS; offset += CATALOG_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("products")
      .select("slug, created_at, updated_at, categories!inner(slug, active)")
      .eq("active", true)
      .eq("categories.active", true)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(offset, offset + CATALOG_PAGE_SIZE - 1);
    if (error || !data) break;

    for (const row of data) {
      const cat = Array.isArray(row.categories) ? row.categories[0] : row.categories;
      if (!cat || cat.active !== true || typeof cat.slug !== "string" || !isCategorySlug(cat.slug)) continue;
      if (typeof row.slug !== "string" || !row.slug) continue;
      entries.push({
        slug: row.slug,
        lastModified:
          typeof row.updated_at === "string" && row.updated_at
            ? row.updated_at
            : typeof row.created_at === "string"
              ? row.created_at
              : new Date().toISOString(),
      });
    }
    if (data.length < CATALOG_PAGE_SIZE) break;
  }

  return entries;
}

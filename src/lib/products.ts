import { cache } from "react";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { kebabCaseCategorySlug } from "@/data/categories";
import type { StorePromotion } from "@/components/home/Promotions";
import { isProductOnSale } from "@/lib/catalog-helpers";
import { mapProduct } from "@/lib/product-mapper";
import { filterProblemSolvingProducts, type ProblemSolvingSubcategorySlug } from "@/lib/problem-solving";
import { matchesProductSearch } from "@/lib/product-search";
import {
  hasRequiredPreorderContract,
  isInvalidPreorderRow,
  PRE_ORDER_PROBE_COLUMN,
  PRE_ORDER_PRODUCT_COLUMNS,
  preOrderContractColumnsForRuntime,
} from "@/lib/preorder-contract";
import { getPreOrderRuntime } from "@/lib/preorder-support";
import type { Product } from "@/types/product";

export { mapProduct };
export type CatalogState = "not-configured" | "unavailable" | "empty" | "ready";
export interface CatalogResult {
  state: CatalogState;
  products: Product[];
}

/** Result of a secondary catalog stream (rails, related items, promotions). */
export interface ProductsStreamResult {
  products: Product[];
  /** True when the query failed — distinct from "no products available". */
  error: boolean;
}

export interface PromotionsStreamResult {
  promotions: StorePromotion[];
  /** True when the query failed — distinct from "no promotions running". */
  error: boolean;
}

/**
 * Variant option groups come from migration 012 and are optional: if that
 * migration has not been applied the embed errors out and we silently retry
 * without it, so the storefront keeps working on older databases.
 */
const VARIANT_OPTIONS_EMBED =
  ", product_variant_options(option_key,option_label,display_as,display_order,is_required,option_values,active)";

const BASE_COLUMNS =
  "id, category_id, subcategory_id, slug, name, description, brand, price_ngn, compare_at_price_ngn, currency_code, image_url, stock_quantity, featured, is_new_arrival, active, attributes, search_terms, created_at, categories!inner(slug,name,active), subcategories(slug,name,active)";
const IMAGES_EMBED = ", product_images(id,image_url,alt_text,sort_order)";
const VARIANTS_EMBED = ", product_variants(id,label,sku,options,price_ngn,stock_quantity,active)";

/**
 * Pre-order contract columns (preorder-contract.ts) ride along the product
 * selects ONLY while the shared DB carries them (cached probe). If a select
 * ever rejects them the ladder strips them and retries, so today's database
 * keeps working unchanged.
 */
interface PreorderSelectState {
  selectEnabled: boolean;
  typeOnly: boolean;
  schemaUnknown: boolean;
}

/** Refresh schema state for each select; no request shares these values. */
async function syncPreOrderState(): Promise<PreorderSelectState> {
  const runtime = await getPreOrderRuntime();
  // An unknown probe tries the full select once; it must not fall back to a
  // select that hides fulfilment truth. A known legacy schema uses no fields.
  return {
    selectEnabled: runtime.supported || runtime.schemaUnknown === true || runtime.typeOnly === true,
    typeOnly: runtime.typeOnly === true,
    schemaUnknown: runtime.schemaUnknown === true,
  };
}

/**
 * Problem-Solving and video columns are optional Admin additions. They ride along while
 * the shared DB has them. A missing-column error disables only that group, and the group
 * is re-tried after CLASSIFICATION_RETRY_MS so a later migration is picked up without a
 * restart. While disabled, products read as not classified and no video is shown.
 */
const PROBLEM_SOLVING_COLUMNS = "is_problem_solving, problem_solving_subcategory_slug";
const VIDEO_COLUMNS =
  "product_video_url, product_video_poster_url, product_video_title, product_video_approved";
const CLASSIFICATION_RETRY_MS = 10 * 60_000;
type ClassificationGroup = "problemSolving" | "video";
const classificationDisabledAt: Partial<Record<ClassificationGroup, number>> = {};

function classificationEnabled(group: ClassificationGroup): boolean {
  const disabledAt = classificationDisabledAt[group];
  if (disabledAt === undefined) return true;
  if (Date.now() - disabledAt >= CLASSIFICATION_RETRY_MS) {
    delete classificationDisabledAt[group];
    return true;
  }
  return false;
}

/** Null unless the error names a classification column and reports it missing. */
export function classificationGroupForError(error: {
  message?: string;
  code?: string;
}): ClassificationGroup | null {
  const message = error.message ?? "";
  const missing =
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /does not exist|could not find|schema cache/i.test(message);
  if (!missing) return null;
  if (/is_problem_solving|problem_solving_subcategory_slug/i.test(message)) return "problemSolving";
  if (/product_video_/i.test(message)) return "video";
  return null;
}

function baseColumns(state: PreorderSelectState): string {
  let columns = BASE_COLUMNS;
  if (state.typeOnly) columns += ", fulfilment_type";
  else if (state.selectEnabled) columns += ", " + PRE_ORDER_PRODUCT_COLUMNS;
  if (classificationEnabled("problemSolving")) columns += ", " + PROBLEM_SOLVING_COLUMNS;
  if (classificationEnabled("video")) columns += ", " + VIDEO_COLUMNS;
  return columns;
}

function requiredPreOrderColumns(state: PreorderSelectState): string[] {
  if (state.typeOnly) return [PRE_ORDER_PROBE_COLUMN];
  if (state.selectEnabled || state.schemaUnknown) {
    return PRE_ORDER_PRODUCT_COLUMNS.split(",").map((column) => column.trim());
  }
  return [];
}

function responseHasRequiredColumns(data: unknown, columns: string[]): boolean {
  if (data === null) return true; // A detail query can legitimately return not-found.
  const rows = Array.isArray(data) ? data : [data];
  return rows.every(
    (row) =>
      typeof row === "object" &&
      row !== null &&
      columns.every((column) => Object.prototype.hasOwnProperty.call(row, column)),
  );
}

interface CatalogSelectRung {
  select: string;
  /** True when this rung cannot load product_variants, so rows are unverified. */
  variantsUnverified: boolean;
}

/** full → legacy(012 missing) → no-variants → base */
const SELECT_RUNG_COUNT = 4;

function buildSelectRungs(state: PreorderSelectState): CatalogSelectRung[] {
  const base = baseColumns(state);
  return [
    { select: base + IMAGES_EMBED + VARIANTS_EMBED + VARIANT_OPTIONS_EMBED, variantsUnverified: false },
    { select: base + IMAGES_EMBED + VARIANTS_EMBED, variantsUnverified: false },
    { select: base + IMAGES_EMBED, variantsUnverified: true },
    { select: base, variantsUnverified: true },
  ];
}

/** Process-lifetime hints so healthy databases pay for one select per query. */
let preferredRung = 0;
let subcategoryEmbedAvailable = true;

export interface CatalogSelectOutcome<T> {
  data: T | null;
  error: { message?: string; code?: string } | null;
  /** True when the product_variants embed could not be loaded this request. */
  variantsUnverified: boolean;
}

/**
 * Chooses the next fallback rung after a failed select. Returns null when the
 * error is unrelated to the embeds we can drop (e.g. the products table itself
 * is denied) so callers surface a real error instead of an empty catalogue.
 */
function rungAfterError(rungIndex: number, error: { message?: string; code?: string }): number | null {
  const message = error.message ?? "";
  let next: number;
  if (/product_variants/i.test(message)) next = 2;
  else if (/product_variant_options/i.test(message)) next = Math.max(rungIndex + 1, 1);
  else if (/product_images/i.test(message)) next = 3;
  else if (error.code === "42P01") next = rungIndex + 1;
  else return null;
  if (next <= rungIndex || next >= SELECT_RUNG_COUNT) return null;
  return next;
}

/**
 * Runs a catalog query through the embed fallback ladder: full select → without
 * migration-012 options → without product_variants (rows flagged
 * variantsUnverified) → base columns. Non-embed failures are returned as errors,
 * never disguised as empty results.
 */
export async function selectWithVariantOptions<T>(
  run: (select: string) => PromiseLike<{ data: T | null; error: { message?: string; code?: string } | null }>,
): Promise<CatalogSelectOutcome<T>> {
  const selectState = await syncPreOrderState();
  let rungs = buildSelectRungs(selectState);
  let rungIndex = Math.min(preferredRung, rungs.length - 1);
  let lastError: { message?: string; code?: string } | null = null;
  let preOrderStripped = false;
  let subcategoryStripped = !subcategoryEmbedAvailable;
  while (rungIndex < rungs.length) {
    const rung = rungs[rungIndex] as CatalogSelectRung;
    const select = subcategoryStripped
      ? rung.select.replace(", subcategories(slug,name,active)", "")
      : rung.select;
    const result = await run(select);
    if (!result.error) {
      const requiredColumns = requiredPreOrderColumns(selectState);
      if (requiredColumns.length && !responseHasRequiredColumns(result.data, requiredColumns)) {
        return {
          data: null,
          error: {
            message: "Product response omitted required fulfilment columns",
            code: "invalid_product_response",
          },
          variantsUnverified: rung.variantsUnverified,
        };
      }
      preferredRung = rungIndex;
      subcategoryEmbedAvailable = !subcategoryStripped;
      return {
        data: result.data,
        error: null,
        variantsUnverified: rung.variantsUnverified,
      };
    }
    lastError = result.error;
    // Classification columns are optional: drop only the group that is missing and retry.
    const classificationGroup = classificationGroupForError(result.error);
    if (classificationGroup && classificationEnabled(classificationGroup)) {
      classificationDisabledAt[classificationGroup] = Date.now();
      rungs = buildSelectRungs(selectState);
      continue;
    }
    // Subcategory is optional for storefront visibility. If its relationship
    // or permissions fail, retry the same verified product/variant select
    // without that embed instead of failing the whole catalogue.
    if (
      !subcategoryStripped &&
      /subcategor/i.test(result.error.message ?? "") &&
      /relationship|permission|does not exist|42P01|42501|42703/i.test(
        `${result.error.message ?? ""} ${result.error.code ?? ""}`,
      )
    ) {
      subcategoryStripped = true;
      subcategoryEmbedAvailable = false;
      continue;
    }
    const preOrderError = result.error.message ?? "";
    const missingPreorderColumns =
      /preorder_/i.test(preOrderError) &&
      (result.error.code === "42703" ||
        result.error.code === "PGRST204" ||
        /does not exist|undefined|could not find.*schema cache/i.test(preOrderError));
    // If the old type column exists but the new Admin columns do not, retain
    // that type in the select so invalid/old pre-orders are hidden, not sold as
    // ordinary in-stock products. Unknown probe states never take this fallback.
    if (
      !preOrderStripped &&
      selectState.selectEnabled &&
      !selectState.typeOnly &&
      missingPreorderColumns &&
      !selectState.schemaUnknown
    ) {
      selectState.selectEnabled = false;
      selectState.typeOnly = true;
      selectState.schemaUnknown = false;
      preOrderStripped = true;
      rungs = buildSelectRungs(selectState);
      continue;
    }
    // A missing type column or any unknown pre-order schema error is a real
    // catalogue failure. Never silently discard the only fulfilment evidence.
    if (
      selectState.selectEnabled &&
      /fulfilment_type|pre_?order_/i.test(preOrderError) &&
      (selectState.schemaUnknown || /fulfilment_type/i.test(preOrderError))
    ) {
      return {
        data: null,
        error: result.error,
        variantsUnverified: rung.variantsUnverified,
      };
    }
    const next = rungAfterError(rungIndex, result.error);
    if (next === null) {
      return {
        data: null,
        error: result.error,
        variantsUnverified: rung.variantsUnverified,
      };
    }
    rungIndex = next;
  }
  return {
    data: null,
    error: lastError,
    variantsUnverified: true,
  };
}

/**
 * Problem-Solving Finds: a targeted, capped query. It filters in the database, so the
 * homepage never loads the whole catalogue. If the classification columns are not
 * available, the result is an error (not an empty list), so the page can say so honestly.
 */
export const getProblemSolvingFinds = cache(
  async (
    options: { limit?: number; subcategorySlug?: string | null } = {},
  ): Promise<ProductsStreamResult> => {
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 24), 1), 96);
    const subcategorySlug = options.subcategorySlug ?? null;
    const supabase = getSupabaseServerClient();
    if (!supabase) return { products: [], error: !isSupabaseConfigured() };
    if (!classificationEnabled("problemSolving")) return { products: [], error: true };
    const outcome = await selectWithVariantOptions<Record<string, unknown>[]>((select) => {
      let query = supabase
        .from("products")
        .select(select)
        .eq("active", true)
        .eq("categories.active", true)
        .eq("is_problem_solving", true);
      if (subcategorySlug) query = query.eq("problem_solving_subcategory_slug", subcategorySlug);
      return query
        .order("featured", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(limit) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string; code?: string } | null;
      }>;
    });
    if (outcome.error || !Array.isArray(outcome.data)) {
      if (outcome.error) console.error("Problem-Solving query failed", outcome.error.code || "unknown");
      return { products: [], error: true };
    }
    return {
      products: filterProblemSolvingProducts(
        mapRows(outcome.data, { variantsUnverified: outcome.variantsUnverified }),
        subcategorySlug as ProblemSolvingSubcategorySlug | null,
      ),
      error: false,
    };
  },
);

const CATALOG_PAGE_SIZE = 500;
const CATALOG_MAX_ITEMS = 5000;

export function mapRows(rows: unknown[], opts?: { variantsUnverified?: boolean }): Product[] {
  const products: Product[] = [];
  let dropped = 0;
  for (const row of rows) {
    const product = mapProduct(row as Record<string, unknown>, {
      ...opts,
    });
    if (product) products.push(product);
    else dropped += 1;
  }
  if (dropped > 0) {
    console.warn(`[catalog] ${dropped} product row(s) hidden because they failed validation`);
  }
  return products;
}

async function queryProductsByIds(ids: string[]): Promise<{ products: Product[]; failed: boolean }> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], failed: !isSupabaseConfigured() };
  if (!ids.length) return { products: [], failed: false };
  const outcome = await selectWithVariantOptions<Record<string, unknown>[]>(
    (select) =>
      supabase
        .from("products")
        .select(select)
        .eq("active", true)
        .in("id", ids)
        .order("created_at", { ascending: false })
        .limit(ids.length) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string; code?: string } | null;
      }>,
  );
  const { data, error } = outcome;
  if (error || !Array.isArray(data)) {
    if (error) console.error("Live catalog ID query failed", error.code || "unknown");
    return { products: [], failed: true };
  }
  return {
    products: mapRows(data, {
      variantsUnverified: outcome.variantsUnverified,
    }),
    failed: false,
  };
}

async function queryAllActiveProducts(
  categorySlug?: string,
): Promise<{ products: Product[]; failed: boolean }> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], failed: !isSupabaseConfigured() };

  const collected: Product[] = [];
  let fetchedRows = 0;
  for (let offset = 0; offset < CATALOG_MAX_ITEMS; offset += CATALOG_PAGE_SIZE) {
    const outcome = await selectWithVariantOptions<Record<string, unknown>[]>((select) => {
      let query = supabase.from("products").select(select).eq("active", true).eq("categories.active", true);
      if (categorySlug) query = query.eq("categories.slug", categorySlug);

      return query
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(offset, offset + CATALOG_PAGE_SIZE - 1) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string; code?: string } | null;
      }>;
    });
    const { data, error } = outcome;

    if (error || !Array.isArray(data)) {
      if (error) console.error("Live catalog query failed", error.code || "unknown");
      return { products: [], failed: true };
    }

    fetchedRows += data.length;
    collected.push(
      ...mapRows(data, {
        variantsUnverified: outcome.variantsUnverified,
      }),
    );
    if (data.length < CATALOG_PAGE_SIZE) break;
  }

  if (fetchedRows >= CATALOG_MAX_ITEMS) {
    console.warn(
      `[catalog] catalog reached the ${CATALOG_MAX_ITEMS}-item cap; older products are omitted from full-catalog views`,
    );
  }

  return { products: collected, failed: false };
}

export const getCatalog = cache(async (categorySlug?: string): Promise<CatalogResult> => {
  if (!isSupabaseConfigured()) return { state: "not-configured", products: [] };
  const result = await queryAllActiveProducts(categorySlug?.trim() || undefined);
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
  if (error || !Array.isArray(data)) {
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

export type ProductDetailResult =
  { state: "ready"; product: Product } | { state: "not-found" } | { state: "unavailable" };

/**
 * Tri-state product lookup: a database failure is reported as "unavailable" and
 * only a genuinely absent product is "not-found" (regression scenario 16). Rows
 * mapped through a degraded select carry `variantsUnverified` so purchases can
 * be gated safely.
 */
export const getProductDetailBySlug = cache(async (slug: string): Promise<ProductDetailResult> => {
  const supabase = getSupabaseServerClient();
  if (!slug.trim()) return { state: "not-found" };
  if (!supabase) return { state: "unavailable" };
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
  const outcome = await selectWithVariantOptions<Record<string, unknown>>(query);
  if (outcome.error) {
    console.error("Product slug lookup failed", outcome.error.code || "unknown");
    return { state: "unavailable" };
  }
  if (!outcome.data) return { state: "not-found" };
  const product = mapProduct(outcome.data as Record<string, unknown>, {
    variantsUnverified: outcome.variantsUnverified,
  });
  if (!product) return { state: "not-found" };
  return { state: "ready", product };
});

export const getProductBySlug = cache(async (slug: string): Promise<Product | undefined> => {
  const detail = await getProductDetailBySlug(slug);
  return detail.state === "ready" ? detail.product : undefined;
});

export const getRelatedProducts = cache(
  async (categoryId: string, excludeProductId: string, limit = 4): Promise<ProductsStreamResult> => {
    const supabase = getSupabaseServerClient();
    if (!categoryId) return { products: [], error: false };
    if (!supabase) return { products: [], error: !isSupabaseConfigured() };
    const outcome = await selectWithVariantOptions<Record<string, unknown>[]>(
      (select) =>
        supabase
          .from("products")
          .select(select)
          .eq("active", true)
          .eq("categories.active", true)
          .eq("category_id", categoryId)
          .neq("id", excludeProductId)
          .order("featured", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(limit) as unknown as PromiseLike<{
          data: Record<string, unknown>[] | null;
          error: { message?: string; code?: string } | null;
        }>,
    );
    if (outcome.error || !Array.isArray(outcome.data)) {
      if (outcome.error) console.error("Related products query failed", outcome.error.code || "unknown");
      return { products: [], error: true };
    }
    return {
      products: mapRows(outcome.data).slice(0, limit),
      error: false,
    };
  },
);

export const getFeaturedProducts = cache(async (limit = 8): Promise<ProductsStreamResult> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], error: !isSupabaseConfigured() };
  const outcome = await selectWithVariantOptions<Record<string, unknown>[]>(
    (select) =>
      supabase
        .from("products")
        .select(select)
        .eq("active", true)
        .eq("categories.active", true)
        .eq("featured", true)
        .order("created_at", { ascending: false })
        .limit(limit) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string; code?: string } | null;
      }>,
  );
  if (outcome.error || !Array.isArray(outcome.data)) {
    if (outcome.error) console.error("Featured products query failed", outcome.error.code || "unknown");
    return { products: [], error: true };
  }
  return {
    products: mapRows(outcome.data).slice(0, limit),
    error: false,
  };
});

export const getNewArrivals = cache(async (limit = 24): Promise<ProductsStreamResult> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], error: !isSupabaseConfigured() };
  const outcome = await selectWithVariantOptions<Record<string, unknown>[]>(
    (select) =>
      supabase
        .from("products")
        .select(select)
        .eq("active", true)
        .eq("categories.active", true)
        .eq("is_new_arrival", true)
        .order("created_at", { ascending: false })
        .limit(limit) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string; code?: string } | null;
      }>,
  );
  if (outcome.error || !Array.isArray(outcome.data)) {
    if (outcome.error) console.error("New arrivals query failed", outcome.error.code || "unknown");
    return { products: [], error: true };
  }
  return {
    products: mapRows(outcome.data).slice(0, limit),
    error: false,
  };
});

export const getOfferProducts = cache(async (limit = 200): Promise<ProductsStreamResult> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], error: !isSupabaseConfigured() };
  const outcome = await selectWithVariantOptions<Record<string, unknown>[]>(
    (select) =>
      supabase
        .from("products")
        .select(select)
        .eq("active", true)
        .eq("categories.active", true)
        .not("compare_at_price_ngn", "is", null)
        .order("created_at", { ascending: false })
        .limit(limit) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string; code?: string } | null;
      }>,
  );
  if (outcome.error || !Array.isArray(outcome.data)) {
    if (outcome.error) console.error("Offer products query failed", outcome.error.code || "unknown");
    return { products: [], error: true };
  }
  return {
    products: mapRows(outcome.data).filter(isProductOnSale),
    error: false,
  };
});

async function searchPublishedCatalogFallback(
  query: string,
  limit: number,
  indexedProducts: Product[] = [],
): Promise<CatalogResult> {
  const result = await queryAllActiveProducts();
  if (result.failed) {
    // A successful indexed response is still useful when the secondary full
    // catalogue read fails. Do not turn those verified rows into an error;
    // only an entirely failed search is unavailable.
    if (indexedProducts.length) {
      return { state: "ready", products: indexedProducts.slice(0, limit) };
    }
    return { state: "unavailable", products: [] };
  }

  // FTS can be non-empty yet still miss category/subcategory terms because the
  // legacy generated vector does not include those relations. Merge both
  // sources instead of letting a partial FTS page suppress valid products.
  const indexedIds = new Set(indexedProducts.map((product) => product.id));
  const additionalProducts = result.products.filter(
    (product) => !indexedIds.has(product.id) && matchesProductSearch(product, query),
  );
  const products = [...indexedProducts, ...additionalProducts].slice(0, limit);
  return { state: products.length ? "ready" : "empty", products };
}

/**
 * Search with an explicit result state. The old function returned null for both
 * configuration/query failures and callers could not distinguish them from an
 * empty result. The indexed query remains the fast path; if it is unavailable
 * or its legacy vector misses a category-only match, the same published rows
 * are matched with the shared utility. No inactive or inactive-category row is
 * introduced by either path.
 */
export const searchCatalogProductsWithState = cache(
  async (query: string, limit = 100): Promise<CatalogResult> => {
    const supabase = getSupabaseServerClient();
    const trimmed = query.trim();
    if (!supabase) {
      return { state: isSupabaseConfigured() ? "unavailable" : "not-configured", products: [] };
    }
    if (!trimmed) return { state: "ready", products: [] };
    const requestedLimit = Number.isFinite(limit) ? Math.floor(limit) : 100;
    const safeLimit = Math.max(1, Math.min(500, requestedLimit));
    const outcome = await selectWithVariantOptions<Record<string, unknown>[]>(
      (select) =>
        supabase
          .from("products")
          .select(select)
          .eq("active", true)
          .eq("categories.active", true)
          .textSearch("search_document", trimmed, { type: "websearch", config: "simple" })
          .limit(safeLimit) as unknown as PromiseLike<{
          data: Record<string, unknown>[] | null;
          error: { message?: string; code?: string } | null;
        }>,
    );
    if (outcome.error || !Array.isArray(outcome.data)) {
      if (outcome.error) console.error("Product search query failed", outcome.error.code || "unknown");
      return searchPublishedCatalogFallback(trimmed, safeLimit);
    }

    const products = mapRows(outcome.data, {
      variantsUnverified: outcome.variantsUnverified,
    });
    // Migration 006 predates category relationships in its generated vector.
    // Always verify against published rows so both empty and partial FTS pages
    // can recover category/subcategory/slug matches during rollout.
    return searchPublishedCatalogFallback(trimmed, safeLimit, products);
  },
);

/** Backwards-compatible array/null API for existing callers. */
export const searchCatalogProducts = cache(async (query: string, limit = 100): Promise<Product[] | null> => {
  if (!query.trim()) return null;
  const result = await searchCatalogProductsWithState(query, limit);
  return result.state === "unavailable" || result.state === "not-configured" ? null : result.products;
});

export async function getPromotions(): Promise<PromotionsStreamResult> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { promotions: [], error: !isSupabaseConfigured() };
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("store_promotions")
    .select("id,title,description,image_url,cta_label,cta_url,starts_at,ends_at")
    .eq("active", true)
    .order("display_order");
  if (error || !Array.isArray(data)) {
    if (error) console.error("Promotions query failed", error.code || "unknown");
    return { promotions: [], error: true };
  }
  return {
    promotions: data.filter(
      (item) => (!item.starts_at || item.starts_at <= now) && (!item.ends_at || item.ends_at >= now),
    ),
    error: false,
  };
}

export const getBestSellers = cache(async (limit = 8): Promise<ProductsStreamResult> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return { products: [], error: !isSupabaseConfigured() };
  const { data, error } = await supabase.rpc("get_public_bestseller_counts", { p_limit: limit });
  if (error || !Array.isArray(data)) {
    if (error) console.error("Best sellers query failed", error.code || "unknown");
    return { products: [], error: true };
  }
  if (!data.length) return { products: [], error: false };
  const rows = data as { product_id: string; paid_units: number }[];
  const sales = new Map<string, number>(rows.map((item) => [item.product_id, Number(item.paid_units)]));
  const fetched = await getProductsByIds([...sales.keys()]);
  if (!fetched) {
    console.error("Best sellers product lookup failed");
    return { products: [], error: true };
  }
  return {
    products: fetched
      .filter((product) => sales.has(product.id))
      .map((product) => ({ ...product, paid_units_sold: sales.get(product.id) }))
      .sort((a, b) => (b.paid_units_sold ?? 0) - (a.paid_units_sold ?? 0))
      .slice(0, limit),
    error: false,
  };
});

export interface SitemapProductEntry {
  slug: string;
  lastModified: string;
}

interface SitemapProductRow extends Record<string, unknown> {
  slug?: string;
  created_at?: string;
  updated_at?: string;
  categories?: { slug?: string; active?: boolean } | { slug?: string; active?: boolean }[] | null;
}

export async function getSitemapProducts(): Promise<SitemapProductEntry[]> {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const runtime = await getPreOrderRuntime();
  // A sitemap is public indexation input, so unknown fulfilment evidence must
  // not result in pre-order URLs being emitted as ordinary products.
  if (runtime.schemaUnknown === true) return [];
  const entries: SitemapProductEntry[] = [];
  const contractColumns = preOrderContractColumnsForRuntime(runtime);
  const select = `slug, created_at, updated_at, categories!inner(slug, active)${
    contractColumns ? `, ${contractColumns}` : ""
  }`;

  for (let offset = 0; offset < CATALOG_MAX_ITEMS; offset += CATALOG_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("products")
      .select(select)
      .eq("active", true)
      .eq("categories.active", true)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(offset, offset + CATALOG_PAGE_SIZE - 1);
    if (error || !Array.isArray(data)) break;

    for (const row of data as unknown as SitemapProductRow[]) {
      const cat = Array.isArray(row.categories) ? row.categories[0] : row.categories;
      if (!cat || cat.active !== true || typeof cat.slug !== "string" || !kebabCaseCategorySlug(cat.slug))
        continue;
      if (typeof row.slug !== "string" || !row.slug) continue;
      if (contractColumns) {
        const rawRow = row as Record<string, unknown>;
        if (!hasRequiredPreorderContract(rawRow, runtime)) continue;
        if (isInvalidPreorderRow(rawRow, runtime)) continue;
      }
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

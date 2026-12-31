import { PROBLEM_SOLVING_TITLE } from "@/lib/problem-solving";
import type { Product } from "@/types/product";

const MAX_ATTRIBUTE_DEPTH = 6;
const MAX_ENTRIES_PER_OBJECT = 100;
const MAX_SEARCH_VALUES = 2_000;

type UnknownRecord = Record<string, unknown>;

/** Optional relations are read defensively for callers that still have raw rows. */
type ProductSearchRelations = {
  category?: { name?: unknown; slug?: unknown } | { name?: unknown; slug?: unknown }[] | null;
  subcategory?: { name?: unknown; slug?: unknown } | { name?: unknown; slug?: unknown }[] | null;
};

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function firstRelation<T>(value: T | T[] | null | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : (value ?? undefined);
}

function addSearchValue(values: string[], value: unknown): void {
  if (values.length >= MAX_SEARCH_VALUES || value === null || value === undefined) return;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return;
  const text = String(value).trim();
  if (text) values.push(text);
}

function addAttributeValues(
  values: string[],
  value: unknown,
  key: string,
  seen: WeakSet<object>,
  depth = 0,
): void {
  if (depth > MAX_ATTRIBUTE_DEPTH || values.length >= MAX_SEARCH_VALUES) return;
  if (value === null || value === undefined) return;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    addSearchValue(values, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, MAX_ENTRIES_PER_OBJECT)) {
      addAttributeValues(values, item, key, seen, depth + 1);
    }
    return;
  }
  if (!isRecord(value) || seen.has(value)) return;
  seen.add(value);

  // Measurements are useful search terms, but arbitrary nested objects are not
  // serialized. Only their meaningful labels/values are traversed.
  if (typeof value.value === "number" && typeof value.unit === "string") {
    addSearchValue(values, `${value.value} ${value.unit}`);
    addSearchValue(values, `${value.value}${value.unit}`);
    return;
  }

  for (const [nestedKey, nestedValue] of Object.entries(value).slice(0, MAX_ENTRIES_PER_OBJECT)) {
    addSearchValue(values, nestedKey.replaceAll("_", " "));
    addAttributeValues(values, nestedValue, nestedKey, seen, depth + 1);
  }
  // Keep the parent key meaningful when a nested value is an object/array.
  addSearchValue(values, key.replaceAll("_", " "));
}

function addVariantValues(product: Product, values: string[]): void {
  const variants = Array.isArray(product.variants) ? product.variants : [];
  for (const variant of variants) {
    if (!isRecord(variant)) continue;
    addSearchValue(values, variant.label);
    addSearchValue(values, variant.sku);
    const options = isRecord(variant.options) ? variant.options : {};
    const seen = new WeakSet<object>();
    for (const [key, value] of Object.entries(options).slice(0, MAX_ENTRIES_PER_OBJECT)) {
      addSearchValue(values, key.replaceAll("_", " "));
      addAttributeValues(values, value, key, seen);
    }
  }

  const optionGroups = Array.isArray(product.variant_options) ? product.variant_options : [];
  for (const option of optionGroups) {
    if (!isRecord(option)) continue;
    addSearchValue(values, option.option_key);
    addSearchValue(values, option.option_label);
    const optionValues = Array.isArray(option.option_values) ? option.option_values : [];
    for (const value of optionValues) addSearchValue(values, value);
  }

  const images = Array.isArray(product.images) ? product.images : [];
  for (const image of images) {
    if (isRecord(image)) addSearchValue(values, image.alt_text);
  }
}

/**
 * Normalize customer input without discarding Unicode letters/numbers. Slugs
 * and punctuation become spaces so hyphenated and underscored searches agree.
 */
export function normalizeSearchText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return "";
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Build a bounded, human-readable search document from the mapped Product.
 * Related category fields are flattened by product-mapper; optional raw
 * relations are also accepted for compatibility with early callers.
 */
export function buildProductSearchText(product: Product): string {
  const values: string[] = [];
  const relations = product as Product & ProductSearchRelations;
  const category = firstRelation(relations.category);
  const subcategory = firstRelation(relations.subcategory);

  addSearchValue(values, product.name);
  addSearchValue(values, product.slug);
  addSearchValue(values, product.brand);
  addSearchValue(values, product.description);
  const searchTerms = Array.isArray(product.search_terms) ? product.search_terms : [];
  for (const term of searchTerms) addSearchValue(values, term);
  addSearchValue(values, product.category_name);
  addSearchValue(values, product.category_slug);
  addSearchValue(values, product.subcategory_name);
  addSearchValue(values, product.subcategory_slug);
  addSearchValue(values, category?.name);
  addSearchValue(values, category?.slug);
  addSearchValue(values, subcategory?.name);
  addSearchValue(values, subcategory?.slug);
  // Problem-Solving labels only exist on products the store marked, so other products'
  // search text and ranking are unchanged.
  if (product.is_problem_solving === true) {
    addSearchValue(values, PROBLEM_SOLVING_TITLE);
    addSearchValue(values, product.problem_solving_subcategory_name);
  }

  const attributes = isRecord(product.attributes) ? product.attributes : {};
  const seen = new WeakSet<object>();
  for (const [key, value] of Object.entries(attributes).slice(0, MAX_ENTRIES_PER_OBJECT)) {
    addSearchValue(values, key.replaceAll("_", " "));
    addAttributeValues(values, value, key, seen);
  }
  addVariantValues(product, values);

  return normalizeSearchText(values.join(" "));
}

function tokenForms(token: string): Set<string> {
  const forms = new Set<string>([token]);
  if (token.length > 3 && token.endsWith("ies")) forms.add(`${token.slice(0, -3)}y`);
  else if (token.length > 3 && /(?:ches|shes|sses|xes|zes)$/.test(token)) {
    forms.add(token.slice(0, -2));
  } else if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    forms.add(token.slice(0, -1));
  }
  return forms;
}

function sharesTokenForm(left: Set<string>, right: Set<string>): boolean {
  for (const form of left) if (right.has(form)) return true;
  return false;
}

/** Match a normalized or raw search document with the shared token rules. */
export function matchesSearchText(searchableText: string, query: string): boolean {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return true;

  const normalizedSearchable = normalizeSearchText(searchableText);
  if (!normalizedSearchable) return false;
  const queryTokens = normalizedQuery.split(" ").filter(Boolean);
  const searchableTokens = normalizedSearchable.split(" ").filter(Boolean);
  const searchableForms = searchableTokens.map(tokenForms);

  // Preserve exact phrase behaviour for multi-word searches (including slugs)
  // while using token forms for single words to avoid arbitrary substring hits.
  if (queryTokens.length > 1 && normalizedSearchable.includes(normalizedQuery)) return true;

  return queryTokens.every((token) => {
    const forms = tokenForms(token);
    return searchableForms.some((candidate) => {
      if (sharesTokenForm(forms, candidate)) return true;
      // Customers often type an incomplete keyword (for example, “head” for
      // “headset”). Keep this conservative: only prefixes of at least three
      // characters, and never turn a short query into an arbitrary substring
      // match. Exact and plural forms above remain the primary behaviour.
      return [...candidate].some(
        (form) => token.length >= 3 && form.startsWith(token) && form.length > token.length,
      );
    });
  });
}

/** Match complete query tokens, with conservative English plural handling. */
export function matchesProductSearch(product: Product, query: string): boolean {
  return matchesSearchText(buildProductSearchText(product), query);
}

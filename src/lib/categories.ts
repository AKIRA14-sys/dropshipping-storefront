import { cache } from "react";
import {
  STORE_CATEGORIES,
  getStaticCategory,
  isCategorySlug,
  kebabCaseCategorySlug,
} from "@/data/categories";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import type { Category, CategorySlug } from "@/types/category";

export interface CategoriesResult {
  categories: Category[];
  /** True when the live category query failed — distinct from "no categories". */
  error: boolean;
}

export interface CategoryLookupResult {
  category: Category | undefined;
  /** True when the lookup failed because of a query error — distinct from "absent". */
  error: boolean;
}

export const getCategories = cache(async (): Promise<CategoriesResult> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return isSupabaseConfigured()
      ? { categories: [], error: true }
      : { categories: STORE_CATEGORIES, error: false };
  }

  const { data, error } = await supabase
    .from("categories")
    .select(
      "id, slug, name, description, image_url, display_order, subcategories(id, slug, name, display_order)",
    )
    .eq("active", true)
    .eq("subcategories.active", true)
    .order("display_order");
  if (error || !data) {
    if (error) console.error("Live category query failed", error.code || "unknown");
    return { categories: [], error: true };
  }

  const categories = data
    .map((row): Category | null => {
      const slug = kebabCaseCategorySlug(row.slug);
      if (!slug) return null;
      const presentation = getStaticCategory(slug);
      return {
        id: row.id,
        slug,
        name: row.name,
        description: row.description || "Browse this department.",
        image_url: row.image_url || presentation?.image_url || null,
        icon_key: presentation?.icon_key || "grid",
        display_order: row.display_order ?? 0,
        subcategories: Array.isArray(row.subcategories)
          ? [...row.subcategories]
              .map((item) => ({
                id: item.id,
                slug: item.slug,
                name: item.name,
                display_order: item.display_order ?? 0,
              }))
              .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
          : [],
      };
    })
    .filter((category): category is Category => Boolean(category))
    .sort((a, b) => a.display_order - b.display_order);

  return { categories, error: false };
});

export const getCategoryBySlug = cache(async (slug: string): Promise<CategoryLookupResult> => {
  const normalized = kebabCaseCategorySlug(slug);
  if (!normalized) return { category: undefined, error: false };
  const { categories, error } = await getCategories();
  return { category: categories.find((category) => category.slug === normalized), error };
});

export function isValidCategorySlug(value: string): value is CategorySlug {
  return isCategorySlug(value);
}

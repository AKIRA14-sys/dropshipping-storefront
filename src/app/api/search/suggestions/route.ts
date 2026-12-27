import { NextResponse } from "next/server";
import { isCategorySlug } from "@/data/categories";
import { matchesSearchText } from "@/lib/product-search";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { searchCatalogProductsWithState } from "@/lib/products";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CategorySuggestionRow = {
  slug: string;
  name: string;
  description?: string | null;
  subcategories?: { slug: string; name: string }[] | null;
};

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (query.length < 2 || query.length > 80) return NextResponse.json({ suggestions: [] });
  const supabase = getSupabaseServerClient();

  const [searchResult, categoryResult] = await Promise.all([
    searchCatalogProductsWithState(query, 6).catch(() => ({
      state: "unavailable" as const,
      products: [],
    })),
    Promise.resolve(
      supabase
        ? supabase
            .from("categories")
            .select("slug,name,description,subcategories(slug,name)")
            .eq("active", true)
            .eq("subcategories.active", true)
            .order("display_order")
            .limit(100)
        : Promise.resolve({ data: [], error: null }),
    ).catch(() => ({ data: [], error: null })),
  ]);

  const suggestions: { label: string; subline: string; href: string; kind: string }[] = [];
  if (searchResult.state !== "unavailable" && searchResult.state !== "not-configured") {
    for (const product of searchResult.products) {
      suggestions.push({
        label: product.name,
        subline: [product.brand, product.category_name].filter(Boolean).join(" · ") || "Product",
        href: `/products/${encodeURIComponent(product.slug)}`,
        kind: "product",
      });
    }
  }

  const categoryRows = (
    Array.isArray(categoryResult.data) ? categoryResult.data : []
  ) as CategorySuggestionRow[];
  for (const category of categoryRows) {
    if (!isCategorySlug(category.slug)) continue;
    const subcategories = Array.isArray(category.subcategories) ? category.subcategories : [];
    const categoryText = [
      category.name,
      category.slug,
      category.description || "",
      ...subcategories.flatMap((subcategory) => [subcategory.name, subcategory.slug]),
    ].join(" ");
    if (matchesSearchText(categoryText, query)) {
      suggestions.push({
        label: category.name,
        subline: "Department",
        href: `/categories/${category.slug}`,
        kind: "category",
      });
    }
    for (const subcategory of subcategories) {
      if (matchesSearchText(`${subcategory.name} ${subcategory.slug} ${category.name}`, query)) {
        suggestions.push({
          label: subcategory.name,
          subline: category.name,
          href: `/categories/${category.slug}?subcategory=${encodeURIComponent(subcategory.slug)}`,
          kind: "subcategory",
        });
      }
    }
  }

  return NextResponse.json(
    { suggestions: suggestions.slice(0, 8) },
    { headers: { "Cache-Control": "private, max-age=15" } },
  );
}

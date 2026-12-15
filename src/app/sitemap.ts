import type { MetadataRoute } from "next";
import { canIndexSite } from "@/config/store";
import { getSiteUrl } from "@/lib/supabase/client";
import { getCategories } from "@/lib/categories";
import { getSitemapProducts } from "@/lib/products";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!canIndexSite()) return [];
  const base = getSiteUrl();
  const [products, categoriesResult] = await Promise.all([getSitemapProducts(), getCategories()]);
  const categories = categoriesResult.categories;
  const staticPaths = [
    "",
    "/explore",
    "/shop",
    "/new-arrivals",
    "/offers",
    "/about",
    "/contact",
    "/faq",
    "/shipping",
    "/returns",
    "/privacy",
    "/terms",
    ...categories.map((category) => `/categories/${category.slug}`),
  ];
  return [
    ...staticPaths.map((path) => ({
      url: `${base}${path}`,
      lastModified: new Date(),
      changeFrequency: "weekly" as const,
      priority: path === "" ? 1 : 0.7,
    })),
    ...products.map((product) => ({
      url: `${base}/products/${product.slug}`,
      lastModified: new Date(product.lastModified),
      changeFrequency: "weekly" as const,
      priority: 0.6,
    })),
  ];
}

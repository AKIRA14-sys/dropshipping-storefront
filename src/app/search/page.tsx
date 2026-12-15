import type { Metadata } from "next";
import { ShopBrowser } from "@/components/products/ProductFilters";
import { getCategories } from "@/lib/categories";
import { getBestSellers, getCatalog, searchCatalogProducts } from "@/lib/products";

export const metadata: Metadata = { title: "Search products", robots: { index: false, follow: true } };
type SearchParams = Promise<{ q?: string; category?: string; sort?: string }>;

export default async function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const query = params.q?.trim() || "";
  const [catalog, ftsMatches, categoriesResult, bestSellerResult] = await Promise.all([
    getCatalog(),
    query ? searchCatalogProducts(query, 200) : Promise.resolve(null),
    getCategories(),
    getBestSellers(50),
  ]);
  const categories = categoriesResult.categories;
  const bestsellerRows = bestSellerResult.products;
  const sales = new Map(bestsellerRows.map((product) => [product.id, product.paid_units_sold ?? 0]));
  const combinedMap = new Map(catalog.products.map((product) => [product.id, product]));
  for (const match of ftsMatches ?? []) {
    if (!combinedMap.has(match.id)) combinedMap.set(match.id, match);
  }
  const products = [...combinedMap.values()].map((product) => ({
    ...product,
    paid_units_sold: sales.get(product.id) ?? 0,
  }));
  const initialSort =
    params.sort === "popular" && bestsellerRows.length ? "popular" : params.sort || "featured";
  return (
    <div className="section-wrap page-section">
      <div className="page-intro">
        <div>
          <span className="eyebrow">SEARCH THE CURRENT CATALOG</span>
          <h1>Find what you’re looking for.</h1>
          <p>
            {query
              ? `Results for “${query}” across published products, brands and keywords.`
              : "Search products, brands, keywords or browse a department."}
          </p>
        </div>
      </div>
      <ShopBrowser
        products={products}
        catalogState={catalog.state}
        categories={categories}
        initialCategory={params.category || "all"}
        initialQuery={query}
        initialSort={initialSort}
      />
    </div>
  );
}

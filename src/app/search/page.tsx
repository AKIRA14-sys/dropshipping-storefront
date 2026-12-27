import type { Metadata } from "next";
import { ShopBrowser } from "@/components/products/ProductFilters";
import { SearchResults } from "@/components/products/SearchResults";
import { getCategories } from "@/lib/categories";
import {
  getBestSellers,
  getCatalog,
  searchCatalogProductsWithState,
  type CatalogResult,
} from "@/lib/products";

export const metadata: Metadata = { title: "Search products", robots: { index: false, follow: true } };
type SearchParams = Promise<{ q?: string; category?: string; subcategory?: string; sort?: string }>;

const unavailableCatalog: CatalogResult = { state: "unavailable", products: [] };

export default async function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const query = params.q?.trim() || "";

  // Start independent requests together. A query never needs the full catalogue;
  // browse-all does, and each path has its own failure result.
  const productRequest = query
    ? searchCatalogProductsWithState(query, 200).catch(() => unavailableCatalog)
    : getCatalog().catch(() => unavailableCatalog);
  const [productResult, categoriesResult, bestSellerResult] = await Promise.all([
    productRequest,
    getCategories().catch(() => ({ categories: [], error: true })),
    getBestSellers(50).catch(() => ({ products: [], error: true })),
  ]);

  const sales = new Map(
    bestSellerResult.products.map((product) => [product.id, product.paid_units_sold ?? 0]),
  );
  const products = productResult.products.map((product) => ({
    ...product,
    paid_units_sold: sales.get(product.id) ?? 0,
  }));
  const initialSort =
    params.sort === "popular" && bestSellerResult.products.length ? "popular" : params.sort || "featured";
  const initialStatus: "success" | "error" =
    productResult.state === "unavailable" || productResult.state === "not-configured" ? "error" : "success";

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
      {query ? (
        <SearchResults
          initialQuery={query}
          initialProducts={products}
          initialStatus={initialStatus}
          categories={categoriesResult.categories}
          initialCategory={params.category || "all"}
          initialSubcategory={params.subcategory || ""}
          initialSort={initialSort}
        />
      ) : (
        <ShopBrowser
          products={products}
          catalogState={productResult.state}
          categories={categoriesResult.categories}
          initialCategory={params.category || "all"}
          initialSubcategory={params.subcategory || ""}
          initialSort={initialSort}
        />
      )}
    </div>
  );
}

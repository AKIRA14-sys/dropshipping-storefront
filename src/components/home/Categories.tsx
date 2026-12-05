import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { Category } from "@/types/category";
import type { Product } from "@/types/product";
import type { CatalogState } from "@/lib/products";
import { CategoryArtwork } from "@/components/categories/CategoryArtwork";

export function Categories({
  categories,
  products = [],
  catalogState = "ready",
  variant = "default",
}: {
  categories: Category[];
  products?: Product[];
  catalogState?: CatalogState;
  variant?: "default" | "home-tiles";
}) {
  if (!categories.length) return null;
  const isHomeTiles = variant === "home-tiles";
  const featuredSubcategories = categories
    .flatMap((category) =>
      category.subcategories.slice(0, 2).map((sub) => ({
        categorySlug: category.slug,
        slug: sub.slug,
        name: sub.name,
      })),
    )
    .slice(0, 12);

  return (
    <section
      className="category-discovery section-wrap"
      id="departments"
      aria-labelledby="department-heading"
    >
      <div className="section-heading app-section-heading">
        <div>
          <span className="eyebrow">SHOP BY CATEGORY</span>
          <h2 id="department-heading">
            {isHomeTiles ? "Explore popular departments" : "Browse all departments"}
          </h2>
        </div>
        <Link href="/explore" className="text-link">
          View all {categories.length} departments <ArrowRight size={15} />
        </Link>
      </div>

      <div
        className={`category-discovery-grid${isHomeTiles ? " home-category-tiles" : ""}`}
        aria-label="Store departments"
      >
        {categories.map((category) => {
          const count = products.filter((product) => product.category_slug === category.slug).length;
          const subCount = category.subcategories.length;
          const countLabel =
            count > 0
              ? `${count} ${count === 1 ? "product" : "products"}`
              : catalogState === "unavailable"
                ? "Temporarily unavailable"
                : subCount > 0
                  ? `${subCount} collections`
                  : "Browse department";
          return (
            <Link
              href={`/categories/${category.slug}`}
              className={`department-card${isHomeTiles ? " home-department-tile" : ""}`}
              key={category.slug}
              aria-label={`${category.name}, ${countLabel}`}
            >
              <CategoryArtwork
                category={category}
                sizes={isHomeTiles ? "(max-width: 760px) 28vw, 14vw" : "(max-width: 700px) 46vw, 22vw"}
                className={isHomeTiles ? "home-department-artwork" : ""}
              />
              <div className={`department-card-copy${isHomeTiles ? " home-department-tile-copy" : ""}`}>
                {isHomeTiles ? (
                  <>
                    <h3>{category.name}</h3>
                    <span className="home-tile-subcount">{countLabel}</span>
                  </>
                ) : (
                  <>
                    <span className="department-card-count">{countLabel}</span>
                    <h3>{category.name}</h3>
                    <p>{category.description}</p>
                  </>
                )}
              </div>
              {!isHomeTiles && (
                <span className="department-card-arrow" aria-hidden="true">
                  <ArrowUpRight size={17} />
                </span>
              )}
            </Link>
          );
        })}
      </div>

      {isHomeTiles && featuredSubcategories.length > 0 && (
        <div className="popular-subcategories-bar" aria-label="Popular subcategories">
          <span className="popular-subcategories-label">Popular right now:</span>
          <div className="popular-subcategories-list">
            {featuredSubcategories.map((sub) => (
              <Link
                key={`${sub.categorySlug}-${sub.slug}`}
                href={`/categories/${sub.categorySlug}?subcategory=${encodeURIComponent(sub.slug)}`}
                className="subcategory-chip"
              >
                {sub.name}
              </Link>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

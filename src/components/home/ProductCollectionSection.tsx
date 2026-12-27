import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { Product } from "@/types/product";
import type { CatalogState } from "@/lib/products";
import { ProductGrid } from "@/components/products/ProductGrid";
import { CatalogErrorState } from "@/components/products/CatalogEmptyState";
import { HomeProductCarousel } from "@/components/home/HomeProductCarousel";

export function ProductCollectionSection({
  title,
  eyebrow,
  products,
  href,
  linkLabel,
  variant = "grid",
  floatProducts = false,
  state = "ready",
}: {
  title: string;
  eyebrow: string;
  products: Product[];
  href: string;
  linkLabel: string;
  variant?: "grid" | "carousel";
  /** Stage 1 motion: float the tiles (new arrivals only; best sellers stay clean). */
  floatProducts?: boolean;
  state?: CatalogState;
}) {
  if (!products.length && state !== "unavailable") return null;
  return (
    <section className="collection-section section-wrap">
      <div className="collection-retail-shell">
        <div className="section-heading">
          <div>
            <span className="eyebrow">{eyebrow}</span>
            <h2>{title}</h2>
          </div>
          <Link href={href} className="text-link">
            {linkLabel} <ArrowRight size={15} />
          </Link>
        </div>
        {!products.length ? (
          <CatalogErrorState />
        ) : variant === "carousel" ? (
          <HomeProductCarousel ariaLabel={title.replace(/[.]+$/, "") + " products"}>
            <ProductGrid
              products={products}
              className="home-carousel-product-grid"
              showPurchaseAction={true}
              floatProducts={floatProducts}
            />
          </HomeProductCarousel>
        ) : (
          <ProductGrid products={products} floatProducts={floatProducts} />
        )}
      </div>
    </section>
  );
}

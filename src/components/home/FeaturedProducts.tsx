import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { Product } from "@/types/product";
import type { CatalogState } from "@/lib/products";
import { ProductGrid } from "@/components/products/ProductGrid";
import { CatalogErrorState } from "@/components/products/CatalogEmptyState";
import { HomeProductCarousel } from "@/components/home/HomeProductCarousel";

export function FeaturedProducts({
  products,
  state = "ready",
}: {
  products: Product[];
  state?: CatalogState;
}) {
  if (!products.length && state !== "unavailable") return null;
  return (
    <section className="featured-section app-product-section">
      <div className="section-wrap featured-retail-shell">
        <div className="section-heading app-section-heading">
          <div>
            <span className="eyebrow">HANDPICKED FOR YOU</span>
            <h2>Featured store picks</h2>
          </div>
          <Link href="/shop" className="text-link">
            Shop all products <ArrowRight size={15} />
          </Link>
        </div>
        {products.length ? (
          <HomeProductCarousel ariaLabel="Featured products">
            <ProductGrid
              products={products}
              className="app-product-grid home-carousel-product-grid"
              showPurchaseAction={true}
              floatProducts
            />
          </HomeProductCarousel>
        ) : (
          <CatalogErrorState />
        )}
      </div>
    </section>
  );
}

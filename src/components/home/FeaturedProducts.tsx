import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { Product } from "@/types/product";
import { ProductGrid } from "@/components/products/ProductGrid";
import { HomeProductCarousel } from "@/components/home/HomeProductCarousel";

export function FeaturedProducts({ products }: { products: Product[] }) {
  if (!products.length) return null;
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
        <HomeProductCarousel ariaLabel="Featured products">
          <ProductGrid
            products={products}
            className="app-product-grid home-carousel-product-grid"
            showPurchaseAction={true}
            floatProducts
          />
        </HomeProductCarousel>
      </div>
    </section>
  );
}

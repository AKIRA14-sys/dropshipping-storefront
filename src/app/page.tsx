import { uniqueDepartmentSpotlight } from "@/lib/catalog-helpers";
import { getCategories } from "@/lib/categories";
import {
  getBestSellers,
  getCatalog,
  getFeaturedProducts,
  getNewArrivals,
  getPromotions,
} from "@/lib/products";
import { Hero } from "@/components/home/Hero";
import { Categories } from "@/components/home/Categories";
import { FeaturedProducts } from "@/components/home/FeaturedProducts";
import { ProductCollectionSection } from "@/components/home/ProductCollectionSection";
import { Promotions } from "@/components/home/Promotions";
import { DepartmentSpotlight } from "@/components/home/DepartmentSpotlight";
import { ScrollReveal } from "@/components/layout/ScrollReveal";

export default async function HomePage() {
  const [catalog, categories, promotions, featured, bestSellers, arrivals] = await Promise.all([
    getCatalog(),
    getCategories(),
    getPromotions(),
    getFeaturedProducts(12),
    getBestSellers(12),
    getNewArrivals(8),
  ]);
  const spotlight = uniqueDepartmentSpotlight(bestSellers, featured, 8);
  return (
    <div className="nextvo-home">
      <ScrollReveal>
        <Hero
          products={spotlight}
          categories={categories}
          catalogState={catalog.state}
          spotlightLabel={bestSellers.length ? "BEST SELLERS · CUSTOMERS LOVE THESE" : "FEATURED PICKS"}
        />
      </ScrollReveal>
      <ScrollReveal>
        <Categories
          categories={categories}
          products={catalog.products}
          catalogState={catalog.state}
          variant="home-tiles"
        />
      </ScrollReveal>
      <ScrollReveal>
        <FeaturedProducts products={featured} />
      </ScrollReveal>
      <ScrollReveal>
        <Promotions promotions={promotions} />
      </ScrollReveal>
      <ScrollReveal>
        <ProductCollectionSection
          title="New arrivals"
          eyebrow="JUST IN"
          products={arrivals}
          href="/new-arrivals"
          linkLabel="Shop all new arrivals"
          variant="carousel"
        />
      </ScrollReveal>
      <ScrollReveal>
        <ProductCollectionSection
          title="Best sellers"
          eyebrow="TOP RATED BY ORDERS"
          products={bestSellers}
          href="/shop?sort=popular"
          linkLabel="View all best sellers"
        />
      </ScrollReveal>
      <ScrollReveal>
        <DepartmentSpotlight categories={categories} products={catalog.products} />
      </ScrollReveal>
    </div>
  );
}

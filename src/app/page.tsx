import { uniqueDepartmentSpotlight } from "@/lib/catalog-helpers";
import { getCategories } from "@/lib/categories";
import {
  getBestSellers,
  getCatalog,
  getFeaturedProducts,
  getNewArrivals,
  getPromotions,
  getProblemSolvingFinds,
  type CatalogResult,
  type CatalogState,
  type ProductsStreamResult,
  type PromotionsStreamResult,
} from "@/lib/products";
import { DEFAULT_PROMO_RUNTIME, DEFAULT_STORE_REVIEWS, DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import { getPromoRuntimeState, getStoreReviews, getStoreSettings } from "@/lib/store-settings-server";
import { Hero } from "@/components/home/Hero";
import { FirstOrdersBanner } from "@/components/home/FirstOrdersBanner";
import { Categories } from "@/components/home/Categories";
import { FeaturedProducts } from "@/components/home/FeaturedProducts";
import { ProductCollectionSection } from "@/components/home/ProductCollectionSection";
import { ProblemSolvingSection } from "@/components/home/ProblemSolvingSection";
import { Promotions } from "@/components/home/Promotions";
import { DepartmentSpotlight } from "@/components/home/DepartmentSpotlight";
import { IbadanTrustSection } from "@/components/home/IbadanTrustSection";
import { HonestReviewsSection } from "@/components/home/HonestReviewsSection";
import { ScrollReveal } from "@/components/layout/ScrollReveal";

const unavailableCatalog: CatalogResult = { state: "unavailable", products: [] };
const failedProducts: ProductsStreamResult = { products: [], error: true };
const failedPromotions: PromotionsStreamResult = { promotions: [], error: true };

export default async function HomePage() {
  const [
    catalog,
    categoriesResult,
    promotionsResult,
    featuredResult,
    bestSellerResult,
    arrivalsResult,
    storeSettings,
    reviews,
    problemSolvingResult,
  ] = await Promise.all([
    getCatalog().catch(() => unavailableCatalog),
    getCategories().catch(() => ({ categories: [], error: true })),
    getPromotions().catch(() => failedPromotions),
    getFeaturedProducts(12).catch(() => failedProducts),
    getBestSellers(12).catch(() => failedProducts),
    getNewArrivals(8).catch(() => failedProducts),
    getStoreSettings().catch(() => DEFAULT_STORE_SETTINGS),
    getStoreReviews().catch(() => DEFAULT_STORE_REVIEWS),
    getProblemSolvingFinds({ limit: 8 }).catch(() => failedProducts),
  ]);
  const categories = categoriesResult.categories;
  const promotions = promotionsResult.promotions;
  const featured = featuredResult.products;
  const bestSellers = bestSellerResult.products;
  const arrivals = arrivalsResult.products;
  const promo = await getPromoRuntimeState(storeSettings).catch(() => DEFAULT_PROMO_RUNTIME);
  const spotlight = uniqueDepartmentSpotlight(bestSellers, featured, 8);
  const featuredState: CatalogState = featuredResult.error
    ? "unavailable"
    : featured.length
      ? "ready"
      : "empty";
  const bestSellerState: CatalogState = bestSellerResult.error
    ? "unavailable"
    : bestSellers.length
      ? "ready"
      : "empty";
  const arrivalsState: CatalogState = arrivalsResult.error
    ? "unavailable"
    : arrivals.length
      ? "ready"
      : "empty";
  const spotlightState: CatalogState = spotlight.length
    ? "ready"
    : featuredResult.error || bestSellerResult.error
      ? "unavailable"
      : catalog.state;

  return (
    <div className="nextvo-home">
      <FirstOrdersBanner promo={promo} />
      <ScrollReveal>
        <Hero
          products={spotlight}
          categories={categories}
          catalogState={catalog.state}
          spotlightState={spotlightState}
          spotlightLabel={bestSellers.length ? "BEST SELLERS · CUSTOMERS LOVE THESE" : "FEATURED PICKS"}
          settings={storeSettings}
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
        <FeaturedProducts products={featured} state={featuredState} />
      </ScrollReveal>
      <ScrollReveal>
        <Promotions promotions={promotions} error={promotionsResult.error} />
      </ScrollReveal>
      <ScrollReveal>
        <ProductCollectionSection
          title="New arrivals"
          eyebrow="JUST IN"
          products={arrivals}
          href="/new-arrivals"
          linkLabel="Shop all new arrivals"
          variant="carousel"
          floatProducts
          state={arrivalsState}
        />
      </ScrollReveal>
      <ScrollReveal>
        <ProductCollectionSection
          title="Best sellers"
          eyebrow="TOP RATED BY ORDERS"
          products={bestSellers}
          href="/shop?sort=popular"
          linkLabel="View all best sellers"
          state={bestSellerState}
        />
      </ScrollReveal>
      <ScrollReveal>
        <ProblemSolvingSection products={problemSolvingResult.products} error={problemSolvingResult.error} />
      </ScrollReveal>
      <ScrollReveal>
        <DepartmentSpotlight categories={categories} products={catalog.products} />
      </ScrollReveal>
      <ScrollReveal>
        <IbadanTrustSection settings={storeSettings} />
      </ScrollReveal>
      <ScrollReveal>
        <HonestReviewsSection reviews={reviews} promo={promo} />
      </ScrollReveal>
    </div>
  );
}

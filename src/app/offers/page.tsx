import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { getCatalogState, getOfferProducts, getPromotions } from "@/lib/products";
import type { CatalogState } from "@/lib/products";
import { ProductGrid } from "@/components/products/ProductGrid";
import { Promotions } from "@/components/home/Promotions";
import { CatalogEmptyState } from "@/components/products/CatalogEmptyState";

export const metadata: Metadata = {
  title: "Deals and offers",
  description: "See current store-managed product offers and campaigns.",
};
export default async function OffersPage() {
  const [baseState, offersResult, promotionsResult] = await Promise.all([
    getCatalogState(),
    getOfferProducts(200),
    getPromotions(),
  ]);
  const offers = offersResult.products;
  const promotions = promotionsResult.promotions;
  const catalogState: CatalogState = offersResult.error ? "unavailable" : baseState;
  return (
    <section className="section-wrap page-section collection-page">
      <div className="page-intro">
        <div>
          <span className="eyebrow">CURRENT STORE OFFERS</span>
          <h1>Deals & offers.</h1>
          <p>Discounts are shown only where the live catalog contains a higher original price.</p>
        </div>
      </div>
      <Promotions promotions={promotions} />
      {catalogState !== "ready" ? (
        <CatalogEmptyState state={catalogState} />
      ) : offers.length ? (
        <ProductGrid products={offers} />
      ) : (
        <div className="empty-state">
          <h2>No current offers are published.</h2>
          <p>We’ll show a price offer here once it has been configured in the catalog.</p>
          <Link href="/shop" className="button button-outline">
            Browse all products <ArrowRight size={15} />
          </Link>
        </div>
      )}
    </section>
  );
}

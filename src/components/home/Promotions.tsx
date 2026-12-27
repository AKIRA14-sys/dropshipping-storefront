import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { isOptimizableImageSrc } from "@/lib/utils";
import { CatalogErrorState } from "@/components/products/CatalogEmptyState";

export interface StorePromotion {
  id: string;
  title: string;
  description: string;
  image_url: string | null;
  cta_label: string | null;
  cta_url: string | null;
  starts_at: string | null;
  ends_at: string | null;
}

function safeInternalUrl(value: string | null): string {
  return value && value.startsWith("/") && !value.startsWith("//") ? value : "/shop";
}

export function Promotions({
  promotions,
  error = false,
}: {
  promotions: StorePromotion[];
  /** A failed request is not the same as a store with no active promotions. */
  error?: boolean;
}) {
  if (error && !promotions.length) {
    return (
      <section className="promotion-section section-wrap" aria-label="Store promotions">
        <CatalogErrorState
          title="We couldn't load promotions right now"
          body="Please try again in a moment. Other store sections are still available."
        />
      </section>
    );
  }
  if (!promotions.length) return null;
  return (
    <section className="promotion-section section-wrap" aria-label="Store promotions">
      {promotions.map((promotion) => (
        <article className="promotion-card promo-reveal" key={promotion.id}>
          {promotion.image_url && (
            <div className="promotion-image">
              <Image
                src={promotion.image_url}
                alt=""
                fill
                sizes="(max-width: 760px) 100vw, 36vw"
                unoptimized={!isOptimizableImageSrc(promotion.image_url)}
              />
            </div>
          )}
          <div className="promotion-copy">
            <span className="eyebrow">FROM THE STORE</span>
            <h2>{promotion.title}</h2>
            <p>{promotion.description}</p>
            <Link className="button button-dark shop-now-cta" href={safeInternalUrl(promotion.cta_url)}>
              {promotion.cta_label || "Explore"} <ArrowRight size={16} />
            </Link>
          </div>
        </article>
      ))}
    </section>
  );
}

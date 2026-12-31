import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, BookOpenCheck, ChevronRight, PackageOpen, RotateCcw } from "lucide-react";
import { formatAttributeValue, STRUCTURED_ATTRIBUTE_KEYS } from "@/lib/product-attributes";
import { getCheckoutRuntimeStatus } from "@/lib/paystack";
import { getProductBySlug, getProductDetailBySlug, getRelatedProducts } from "@/lib/products";
import { getStoreReviews } from "@/lib/store-settings-server";
import { DEFAULT_PROMO_RUNTIME, DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import { HonestReviewsSection } from "@/components/home/HonestReviewsSection";
import { ProductGallery } from "@/components/products/ProductGallery";
import { PROBLEM_SOLVING_TITLE } from "@/lib/problem-solving";
import { ProductPurchasePanel } from "@/components/products/ProductPurchasePanel";
import { SampleReviews } from "@/components/products/SampleReviews";
import { RecentlyViewed } from "@/components/products/RecentlyViewed";
import { ProductGrid } from "@/components/products/ProductGrid";
import { productJsonLd } from "@/lib/seo";
import type { Product } from "@/types/product";

type Params = Promise<{ slug: string }>;

const EXTRA_STRUCTURED_KEYS = new Set([
  "whats_in_the_box",
  "in_the_box",
  "how_to_use",
  "usage_guide",
  "warranty",
]);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  return product
    ? {
        title: product.name,
        description: product.description,
        openGraph: {
          title: product.name,
          description: product.description,
          images: product.image_url ? [product.image_url] : [],
        },
      }
    : {};
}

function attributeLabel(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

function extractStringListOrText(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
      .map((item) => item.trim());
  }
  if (typeof raw === "string" && raw.trim()) {
    return raw
      .split(/\r?\n|•|;/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function AttributeList({ product }: { product: Product }) {
  const attributes = product.attributes ?? {};
  const specs =
    attributes.specifications &&
    typeof attributes.specifications === "object" &&
    !Array.isArray(attributes.specifications)
      ? Object.entries(attributes.specifications).flatMap(([key, value]) => {
          const rendered = formatAttributeValue(value);
          return rendered ? [[key, rendered] as const] : [];
        })
      : [];
  const entries = Object.entries(attributes)
    .filter(([key]) => !STRUCTURED_ATTRIBUTE_KEYS.has(key) && !EXTRA_STRUCTURED_KEYS.has(key))
    .flatMap(([key, value]) => {
      const rendered = formatAttributeValue(value);
      return rendered ? [[key, rendered] as const] : [];
    });
  const combined = new Map<string, string>();
  for (const [key, value] of [...specs, ...entries]) {
    if (!combined.has(key)) combined.set(key, value);
  }
  if (!combined.size) return null;
  return (
    <section className="product-specifications">
      <h2>Product specifications</h2>
      <dl>
        {[...combined.entries()].map(([key, value]) => (
          <div key={key}>
            <dt>{attributeLabel(key)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default async function ProductPage({ params }: { params: Params }) {
  const { slug } = await params;
  const detail = await getProductDetailBySlug(slug);
  if (detail.state === "not-found") notFound();
  if (detail.state === "unavailable") {
    // A database failure is an error state, not a 404: the product may well
    // exist. Tell the customer honestly and offer a retry (regression 16).
    return (
      <div className="app-product-route">
        <div className="section-wrap product-detail-page app-product-detail-page">
          <section className="pdp-load-error" role="alert">
            <h1>We couldn&apos;t load this product right now</h1>
            <p>
              There is a temporary problem reaching our catalogue — this item has not been removed. Please
              refresh this page, or message us on WhatsApp and we&apos;ll confirm availability for you.
            </p>
            <Link href={`/products/${slug}`} className="button button-primary">
              Try again
            </Link>
          </section>
        </div>
      </div>
    );
  }
  const product = detail.product;

  const [relatedResult, checkoutStatus, reviews] = await Promise.all([
    getRelatedProducts(product.category_id, product.id, 4),
    getCheckoutRuntimeStatus(),
    getStoreReviews(),
  ]);
  const related = relatedResult.products;

  const settings = checkoutStatus.storeSettings ?? DEFAULT_STORE_SETTINGS;
  const promo = checkoutStatus.promo ?? DEFAULT_PROMO_RUNTIME;

  const descriptionAvailable = Boolean(product.description.trim());
  const shortDescription =
    typeof product.attributes?.short_description === "string"
      ? product.attributes.short_description.trim()
      : "";
  const keyFeatures = Array.isArray(product.attributes?.key_features)
    ? product.attributes.key_features
        .filter((feature): feature is string => typeof feature === "string" && Boolean(feature.trim()))
        .map((feature) => feature.trim())
    : [];

  const inTheBoxItems = extractStringListOrText(
    product.attributes?.whats_in_the_box ?? product.attributes?.in_the_box,
  );
  const howToUseSteps = extractStringListOrText(
    product.attributes?.how_to_use ?? product.attributes?.usage_guide,
  );

  const jsonLd = productJsonLd(product);

  return (
    <div className="app-product-route">
      <div className="section-wrap product-detail-page app-product-detail-page">
        <nav className="product-breadcrumbs" aria-label="Breadcrumb">
          <Link href="/shop">
            <ArrowLeft size={15} /> Shop
          </Link>
          <ChevronRight size={14} />
          <Link href={`/categories/${product.category_slug}`}>{product.category_name}</Link>
          {product.subcategory_name && (
            <>
              <ChevronRight size={14} />
              <span>{product.subcategory_name}</span>
            </>
          )}
        </nav>

        <div className="product-detail">
          <ProductGallery product={product} />
          <div className="detail-copy">
            <span className="eyebrow">
              {product.category_name.toUpperCase()}
              {product.subcategory_name ? ` · ${product.subcategory_name.toUpperCase()}` : ""}
            </span>
            {product.brand && <p className="detail-brand">{product.brand}</p>}
            {product.is_problem_solving && (
              <p className="ps-classification-line">
                <span>
                  {PROBLEM_SOLVING_TITLE}
                  {product.problem_solving_subcategory_name
                    ? ` → ${product.problem_solving_subcategory_name}`
                    : ""}
                </span>
              </p>
            )}
            <h1>{product.name}</h1>
            <ProductPurchasePanel
              product={product}
              checkoutEnabled={checkoutStatus.enabled}
              storeSettings={settings}
              promo={promo}
            />
            {product.category_name && (
              <p className="detail-category-link">
                More from <Link href={`/categories/${product.category_slug}`}>{product.category_name}</Link>
              </p>
            )}
          </div>
        </div>

        {(descriptionAvailable || shortDescription || keyFeatures.length > 0) && (
          <section className="product-description-section" aria-labelledby="product-description-heading">
            <h2 id="product-description-heading">About this item</h2>
            {descriptionAvailable && <p className="detail-description">{product.description}</p>}
            {shortDescription && <p className="detail-description">{shortDescription}</p>}
            {keyFeatures.length > 0 && (
              <ul className="product-key-features">
                {keyFeatures.map((feature, index) => (
                  <li key={`${index}-${feature}`}>{feature}</li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* Story Feature #9 + #6: What is in the Box, How to Use It, and Easy 3-Step Return */}
        <section className="pdp-practical-grid" aria-label="Package contents, usage guide, and return policy">
          <article className="pdp-practical-card">
            <div className="pdp-practical-head">
              <PackageOpen size={19} aria-hidden="true" />
              <h2>What is in the box</h2>
            </div>
            <ul className="pdp-practical-list">
              {inTheBoxItems.length > 0 ? (
                inTheBoxItems.map((item, idx) => <li key={`${idx}-${item}`}>{item}</li>)
              ) : (
                <>
                  <li>1 × {product.name} (inspected &amp; tested before dispatch)</li>
                  <li>Manufacturer accessories included in retail pack</li>
                  {promo.active && promo.giftLabel && (
                    <li>
                      Bonus for first {promo.limit} orders: {promo.giftLabel}
                    </li>
                  )}
                </>
              )}
            </ul>
          </article>

          <article className="pdp-practical-card">
            <div className="pdp-practical-head">
              <BookOpenCheck size={19} aria-hidden="true" />
              <h2>How to use it</h2>
            </div>
            <ol className="pdp-practical-list is-numbered">
              {howToUseSteps.length > 0 ? (
                howToUseSteps.map((step, idx) => <li key={`${idx}-${step}`}>{step}</li>)
              ) : (
                <>
                  <li>Unpack carefully and check all accessories when you receive your package.</li>
                  <li>
                    Follow the quick guide inside the pack (or message NEXTVO on WhatsApp{" "}
                    <strong>{settings.whatsappNumber}</strong> for instant setup help).
                  </li>
                  <li>
                    Keep the clean box for {settings.returnWindowDaysMax} days in case you need support.
                  </li>
                </>
              )}
            </ol>
          </article>

          <article className="pdp-practical-card">
            <div className="pdp-practical-head">
              <RotateCcw size={19} aria-hidden="true" />
              <h2>
                {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} days easy return
              </h2>
            </div>
            <ol className="pdp-practical-list is-numbered">
              <li>
                If the item doesn&apos;t work or has a fault, message{" "}
                <strong>{settings.whatsappNumber}</strong> within {settings.returnWindowDaysMin}–
                {settings.returnWindowDaysMax} days.
              </li>
              <li>Send a short clear WhatsApp video showing the fault.</li>
              <li>
                {settings.ownerName}&apos;s team arranges a quick replacement or return—no long stories.
              </li>
            </ol>
          </article>
        </section>

        <AttributeList product={product} />

        {related.length > 0 && (
          <section className="related-products">
            <div className="section-heading">
              <div>
                <span className="eyebrow">SAME DEPARTMENT</span>
                <h2>More items you may like</h2>
              </div>
            </div>
            <ProductGrid products={related} />
          </section>
        )}

        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
        />
      </div>

      <HonestReviewsSection reviews={reviews} promo={promo} compact />
      <SampleReviews productId={product.id} />
      <RecentlyViewed currentProduct={product} />
    </div>
  );
}

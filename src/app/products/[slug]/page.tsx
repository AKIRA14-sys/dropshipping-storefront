import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { formatAttributeValue, STRUCTURED_ATTRIBUTE_KEYS } from "@/lib/product-attributes";
import { getCheckoutRuntimeStatus } from "@/lib/paystack";
import { getProductBySlug, getRelatedProducts } from "@/lib/products";
import { ProductGallery } from "@/components/products/ProductGallery";
import { ProductPurchasePanel } from "@/components/products/ProductPurchasePanel";
import { RecentlyViewed } from "@/components/products/RecentlyViewed";
import { ProductGrid } from "@/components/products/ProductGrid";
import { productJsonLd } from "@/lib/seo";
import type { Product } from "@/types/product";

type Params = Promise<{ slug: string }>;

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
    .filter(([key]) => !STRUCTURED_ATTRIBUTE_KEYS.has(key))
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
      <h2>Product details</h2>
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
  const product = await getProductBySlug(slug);
  if (!product) notFound();
  const [related, checkoutStatus] = await Promise.all([
    getRelatedProducts(product.category_id, product.id, 4),
    getCheckoutRuntimeStatus(),
  ]);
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
            <h1>{product.name}</h1>
            <ProductPurchasePanel product={product} checkoutEnabled={checkoutStatus.enabled} />
            {product.category_name && (
              <p className="detail-category-link">
                More from <Link href={`/categories/${product.category_slug}`}>{product.category_name}</Link>
              </p>
            )}
          </div>
        </div>
        {(descriptionAvailable || shortDescription || keyFeatures.length > 0) && (
          <section className="product-description-section" aria-labelledby="product-description-heading">
            <h2 id="product-description-heading">Product description</h2>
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
        <AttributeList product={product} />
        {related.length > 0 && (
          <section className="related-products">
            <div className="section-heading">
              <div>
                <span className="eyebrow">SAME DEPARTMENT</span>
                <h2>More to explore.</h2>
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
      <RecentlyViewed currentProduct={product} />
    </div>
  );
}

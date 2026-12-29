import Link from "next/link";
import { ArrowUpRight, ImageOff } from "lucide-react";
import {
  productCanPreorder,
  productCompareAtPrice,
  productDisplayPrice,
  productHasStock,
  productIsPreorder,
} from "@/lib/catalog-helpers";
import type { Product } from "@/types/product";
import { PRE_ORDER_DISCLOSURE, PRE_ORDER_PAYMENT_DISCLOSURE } from "@/lib/preorder-contract";
import { formatPrice } from "@/lib/utils";
import { AddToCartButton } from "@/components/products/AddToCartButton";
import { WishlistButton } from "@/components/products/WishlistButton";
import { ProductCardImage } from "@/components/products/ProductCardImage";
import { QuickViewButton } from "@/components/products/QuickViewModal";

export function ProductCard({
  product,
  showPurchaseAction = true,
}: {
  product: Product;
  showPurchaseAction?: boolean;
}) {
  const displayPrice = productDisplayPrice(product);
  const comparePrice = productCompareAtPrice(product);
  const onSale = comparePrice !== null;
  const discount = onSale ? Math.round((1 - displayPrice / comparePrice) * 100) : 0;
  const available = productHasStock(product);
  const preOrder = productIsPreorder(product);
  const preOrderAvailable = productCanPreorder(product);
  const secondaryImage = product.images[1];
  const primaryImageUrl = product.card_image_url || product.image_url;

  return (
    <article className="product-card">
      <Link
        className="product-image-link"
        href={`/products/${product.slug}`}
        aria-label={`View ${product.name}`}
      >
        <div className="product-image-wrap">
          {primaryImageUrl ? (
            <ProductCardImage
              src={primaryImageUrl}
              fallbackSrc={product.card_image_url ? product.image_url : undefined}
              alt={product.name}
              sizes="(max-width: 640px) 48vw, (max-width: 1024px) 30vw, 22vw"
              className="product-image"
            />
          ) : (
            <div className="product-image-placeholder" role="img" aria-label="No product image available">
              <ImageOff size={30} aria-hidden="true" />
              <span>Image coming soon</span>
            </div>
          )}
          {secondaryImage && (
            <ProductCardImage
              src={secondaryImage.card_image_url || secondaryImage.image_url}
              fallbackSrc={secondaryImage.card_image_url ? secondaryImage.image_url : undefined}
              alt={secondaryImage.alt_text || product.name}
              sizes="(max-width: 640px) 48vw, (max-width: 1024px) 30vw, 22vw"
              className="product-image product-image-secondary"
            />
          )}
          <div className="product-badge-stack">
            {preOrder && <span className="preorder-badge">PRE-ORDER{preOrderAvailable ? "" : " · PAUSED"}</span>}
            {onSale && discount > 0 && <span className="sale-badge">-{discount}%</span>}
            {!onSale && product.is_new_arrival && <span className="new-badge">New</span>}
          </div>
          {preOrder && !preOrderAvailable ? (
            <span className="stock-badge">Pre-order paused</span>
          ) : (
            !available && <span className="stock-badge">Out of stock</span>
          )}
        </div>
      </Link>
      <WishlistButton product={product} compact />
      <QuickViewButton product={product} />
      <div className="product-card-copy">
        <div className="product-meta-top">
          <span className="product-category">{product.subcategory_name || product.category_name}</span>
          {product.brand && <span className="product-brand">{product.brand}</span>}
        </div>
        <Link href={`/products/${product.slug}`} className="product-name">
          {product.name}
        </Link>
        <div className="price-row">
          <strong>
            {product.variants.length ? "From " : ""}
            {formatPrice(displayPrice, product.currency_code)}
          </strong>
          {onSale && <del>{formatPrice(comparePrice, product.currency_code)}</del>}
        </div>
        {preOrder && product.fulfilment?.minDeliveryDays != null && product.fulfilment.maxDeliveryDays != null && (
          <div className="preorder-card-disclosure">
            <span>
              Pre-Order{preOrderAvailable ? "" : " · Paused"} · Ships from overseas · Estimated delivery:{" "}
              {product.fulfilment.minDeliveryDays}–{product.fulfilment.maxDeliveryDays} days (estimate, not a
              guaranteed date)
            </span>
            <span>{PRE_ORDER_DISCLOSURE}</span>
            <span>{PRE_ORDER_PAYMENT_DISCLOSURE}</span>
          </div>
        )}
        {showPurchaseAction && (
          <div className="product-card-cta">
            {product.variants.length ? (
              <Link href={`/products/${product.slug}`} className="button button-outline product-options-link">
                Select options <ArrowUpRight size={14} />
              </Link>
            ) : (
              <AddToCartButton product={product} compact />
            )}
          </div>
        )}
      </div>
    </article>
  );
}

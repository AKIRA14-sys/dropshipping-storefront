import Link from "next/link";
import { ImageOff } from "lucide-react";
import {
  productCanPreorder,
  productCompareAtPrice,
  productDisplayPrice,
  productHasStock,
  productIsPreorder,
} from "@/lib/catalog-helpers";
import type { Product } from "@/types/product";
import { formatPrice } from "@/lib/utils";
import { ProductCardImage } from "@/components/products/ProductCardImage";

/**
 * Minimal storefront card: image, name, price and up to two corner badges. Purchase actions,
 * wishlist, quick view and the long pre-order disclosure live on the product page, so
 * the grid stays calm and every card is the same height. The whole card is the link.
 */
export function ProductCard({
  product,
  showPurchaseAction: _showPurchaseAction = true,
}: {
  product: Product;
  /** Kept for call-site compatibility. Cards no longer carry purchase actions. */
  showPurchaseAction?: boolean;
}) {
  const displayPrice = productDisplayPrice(product);
  const comparePrice = productCompareAtPrice(product);
  const onSale = comparePrice !== null;
  const discount = onSale ? Math.round((1 - displayPrice / comparePrice) * 100) : 0;
  const available = productHasStock(product);
  const preOrder = productIsPreorder(product);
  const preOrderAvailable = productCanPreorder(product);
  const primaryImageUrl = product.card_image_url || product.image_url;
  const href = `/products/${product.slug}`;

  // Two independent corner badges plus one status label. Problem-Solving is a discovery
  // tag (top-left); Pre-order is a purchase state (top-right, only when purchasable).
  // Sale, new-arrival, paused and out-of-stock labels sit bottom-left so they never
  // collide with a corner badge. Pre-order products never show an out-of-stock label.
  const problemSolving = product.is_problem_solving === true;
  const preOrderBadge = preOrder && preOrderAvailable;
  let status: { label: string; tone: "sale" | "new" | "soldout" } | null = null;
  if (preOrder && !preOrderAvailable) status = { label: "Paused", tone: "soldout" };
  else if (onSale && discount > 0) status = { label: `-${discount}%`, tone: "sale" };
  else if (!onSale && product.is_new_arrival) status = { label: "New", tone: "new" };
  else if (!available && !preOrderAvailable) status = { label: "Out of stock", tone: "soldout" };

  return (
    <article className="product-card">
      <Link className="product-image-link" href={href} aria-label={`View ${product.name}`}>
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
              <ImageOff size={28} aria-hidden="true" />
            </div>
          )}
          {problemSolving && (
            <span className="product-card-badge product-card-badge--problem-solving">Problem-Solving</span>
          )}
          {preOrderBadge && (
            <span className="product-card-badge product-card-badge--preorder">Pre-order</span>
          )}
          {status && (
            <span className={`product-card-status product-card-status--${status.tone}`}>{status.label}</span>
          )}
        </div>
        <div className="product-card-body">
          <h3 className="product-card-name">{product.name}</h3>
          <div className="product-card-price">
            <strong>
              {product.variants.length ? "From " : ""}
              {formatPrice(displayPrice, product.currency_code)}
            </strong>
            {onSale && <del>{formatPrice(comparePrice, product.currency_code)}</del>}
          </div>
        </div>
      </Link>
    </article>
  );
}

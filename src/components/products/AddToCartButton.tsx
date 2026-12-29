"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, ShoppingBag } from "lucide-react";
import { useCart } from "@/context/CartContext";
import type { Product, ProductVariant } from "@/types/product";
import { productCanPreorder, productIsPreorder } from "@/lib/catalog-helpers";

export function AddToCartButton({
  product,
  compact = false,
  selectedVariant = null,
  quantity = 1,
  actionLabel,
  onAdded,
  beforeAdd,
}: {
  product: Product;
  compact?: boolean;
  selectedVariant?: ProductVariant | null;
  quantity?: number;
  actionLabel?: string;
  onAdded?: () => void;
  /**
   * Runs before the cart is touched. Returning false cancels the add so the
   * caller can explain which choice is missing.
   */
  beforeAdd?: () => boolean;
}) {
  const { addItem, verification } = useCart();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [added, setAdded] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const preOrder = productIsPreorder(product);
  const preOrderReady = preOrder && productCanPreorder(product);
  const purchaseLabel = actionLabel ?? (preOrderReady ? "Pre-Order Now" : "Add to bag");
  const available = preOrderReady
    ? 20
    : selectedVariant
      ? selectedVariant.stock_quantity
      : product.variants.length
        ? Math.max(...product.variants.map((variant) => variant.stock_quantity), 0)
        : product.stock_quantity;
  // A paused or otherwise blocked pre-order is never purchasable and is never
  // presented as ordinary in-stock inventory.
  if (preOrder && !preOrderReady) {
    return (
      <div className={`add-button-wrap add-button-unverified ${compact ? "button-compact" : ""}`}>
        <button type="button" className="button button-solid add-button" disabled aria-disabled="true">
          Pre-Order is not available · paused
        </button>
        <p className="add-button-unverified-note" role="status">
          This pre-order is not accepting new orders right now. Please check back soon or message us and
          we&apos;ll help with availability.
        </p>
      </div>
    );
  }
  // Purchase safety (Phase 8): when the catalog could not load product_variants
  // (e.g. a table permission failure), the absence of required colour/size
  // options cannot be trusted, so the add must be blocked with a clear signal.
  if (product.variantsUnverified) {
    return (
      <div className={`add-button-wrap add-button-unverified ${compact ? "button-compact" : ""}`}>
        <button type="button" className="button button-solid add-button" disabled aria-disabled="true">
          Options can&apos;t be verified
        </button>
        <p className="add-button-unverified-note" role="status">
          We can&apos;t confirm this item&apos;s colour/size options right now, so it can&apos;t be added to
          the bag. Please refresh or contact us and we&apos;ll confirm availability.
        </p>
      </div>
    );
  }
  const variantRequired = product.variants.length > 0 && !selectedVariant && available > 0;
  if (variantRequired)
    return (
      <Link
        href={`/products/${product.slug}`}
        className={`button button-outline add-button ${compact ? "button-compact" : ""}`}
      >
        Choose options <ArrowRight size={15} />
      </Link>
    );
  const disabled = pending || verification !== "verified" || available <= 0;
  const label =
    available <= 0
      ? "Out of stock"
      : verification === "checking" || pending
        ? "Checking availability…"
        : verification !== "verified"
          ? "Availability unavailable"
          : purchaseLabel;
  async function handleAdd() {
    if (disabled) return;
    if (beforeAdd && !beforeAdd()) return;
    setPending(true);
    setFeedback("");
    const safeQuantity = Math.max(1, Math.min(Math.floor(quantity), available));
    const success = await addItem(product, safeQuantity, selectedVariant);
    setAdded(success);
    setFeedback(
      success
        ? `${product.name} added to your bag.`
        : `${product.name} or the selected option is no longer available. The bag was not updated.`,
    );
    if (success) {
      if (typeof window !== "undefined") {
        // Origin rect lets MotionRuntime fly a thumbnail toward the cart; it
        // is decorative only and never affects the cart operation.
        const originRect = buttonRef.current?.getBoundingClientRect() ?? null;
        window.dispatchEvent(
          new CustomEvent("storefront:cart-item-added", {
            detail: {
              productName: product.name,
              variantLabel: selectedVariant?.label ?? null,
              quantity: safeQuantity,
              imageUrl: product.card_image_url || product.image_url || null,
              originRect: originRect
                ? {
                    left: originRect.left,
                    top: originRect.top,
                    width: originRect.width,
                    height: originRect.height,
                  }
                : null,
            },
          }),
        );
      }
      onAdded?.();
      window.setTimeout(() => setAdded(false), 1500);
    }
    setPending(false);
  }
  return (
    <>
      <button
        ref={buttonRef}
        className={`button button-dark add-button ${compact ? "button-compact" : ""}${added ? " is-added" : ""}`}
        type="button"
        disabled={disabled}
        onClick={() => void handleAdd()}
        aria-label={added ? `${product.name} added to bag` : `${label}: ${product.name}`}
      >
        {added ? (
          <>
            <Check size={16} /> Added
          </>
        ) : available <= 0 ? (
          label
        ) : verification === "verified" && !pending ? (
          <>
            <ShoppingBag size={16} /> {purchaseLabel}
          </>
        ) : (
          label
        )}
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {feedback}
      </span>
    </>
  );
}

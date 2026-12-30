"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Clock,
  Eye,
  Minus,
  Plus,
  QrCode,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Truck,
} from "lucide-react";
import { AddToCartButton } from "@/components/products/AddToCartButton";
import {
  estimateDeliveryRange,
  formatDeliveryRange,
  PRE_ORDER_DISCLOSURE,
  PRE_ORDER_FALLBACK_MESSAGE,
  PRE_ORDER_PAYMENT_DISCLOSURE,
  PRE_ORDER_PRODUCT_PAGE_COPY,
} from "@/lib/preorder-contract";
import { productCanPreorder, productIsPreorder } from "@/lib/catalog-helpers";
import { DeliveryEstimator } from "@/components/products/DeliveryEstimator";
import { ShareProductButton } from "@/components/products/ShareProductButton";
import { WishlistButton } from "@/components/products/WishlistButton";
import { useCart } from "@/context/CartContext";
import { DEFAULT_PROMO_RUNTIME, DEFAULT_STORE_SETTINGS, formatWhatsAppHref } from "@/lib/store-settings";
import { VariantSelector } from "@/components/products/VariantSelector";
import {
  buildOptionGroups,
  evaluateSelection,
  variantPrice,
  variantStock,
  variantSummary,
  type VariantOptions,
} from "@/lib/variant-selection";
import { VARIANT_COLOUR_CHANGE_EVENT, type VariantColourChangeDetail } from "@/lib/variant-image";
import type { Product, ProductVariant } from "@/types/product";
import type { PaymentPlan, PromoRuntimeState, StoreSettings } from "@/types/store-settings";
import { formatPrice } from "@/lib/utils";

export function ProductPurchasePanel({
  product,
  checkoutEnabled = false,
  storeSettings = DEFAULT_STORE_SETTINGS,
  promo = DEFAULT_PROMO_RUNTIME,
}: {
  product: Product;
  checkoutEnabled?: boolean;
  storeSettings?: StoreSettings;
  promo?: PromoRuntimeState;
}) {
  const router = useRouter();
  const { addItem, verification } = useCart();
  const [options, setOptions] = useState<VariantOptions>({});
  const [simpleVariant, setSimpleVariant] = useState("");
  const [invalidKeys, setInvalidKeys] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [buyingPlan, setBuyingPlan] = useState<PaymentPlan | null>(null);
  const [addBlocked, setAddBlocked] = useState<string | null>(null);

  const groups = useMemo(() => buildOptionGroups(product), [product]);
  const usesCombinations = groups.length > 0;
  const selection = useMemo(() => evaluateSelection(product, options), [product, options]);

  const selectedVariant: ProductVariant | null = usesCombinations
    ? selection.variant
    : (product.variants.find((variant) => variant.id === simpleVariant) ?? null);

  const preOrder = productIsPreorder(product);
  const preOrderReady = preOrder && productCanPreorder(product);
  const preOrderConfig = preOrder ? (product.fulfilment ?? null) : null;
  const preOrderEstimateDays =
    preOrder &&
    preOrderConfig?.minDeliveryDays !== null &&
    preOrderConfig?.minDeliveryDays !== undefined &&
    preOrderConfig?.maxDeliveryDays !== null &&
    preOrderConfig?.maxDeliveryDays !== undefined
      ? { min: preOrderConfig.minDeliveryDays, max: preOrderConfig.maxDeliveryDays }
      : null;
  const deliveryRange =
    preOrderEstimateDays !== null
      ? estimateDeliveryRange(new Date(), preOrderEstimateDays.min, preOrderEstimateDays.max)
      : null;
  const baseAvailable = preOrder
    ? preOrderReady
    : product.variants.length
      ? product.variants.some((variant) => variant.stock_quantity > 0)
      : product.stock_quantity > 0;
  const selectedPrice = variantPrice(selectedVariant, product);
  const comparePrice =
    selectedVariant?.price_ngn === null || selectedVariant?.price_ngn === undefined
      ? product.compare_at_price_ngn
      : null;
  const rawStock = product.variants.length
    ? selectedVariant
      ? variantStock(selectedVariant, product)
      : null
    : product.stock_quantity;
  const stock = usesCombinations ? (selection.variant ? selection.variant.stock_quantity : null) : rawStock;
  const onSale = comparePrice !== null && comparePrice > selectedPrice;
  // Pre-order lines are ordered from the supplier after payment: physical stock
  // does not gate quantity, the standard 20-unit cap does.
  const maxQuantity = preOrderReady ? 20 : stock === null ? 0 : Math.max(0, Math.min(20, stock));

  // A product is purchasable only when the *chosen* thing is valid.
  const hasChosen = usesCombinations
    ? Boolean(selectedVariant)
    : product.variants.length
      ? Boolean(selectedVariant)
      : true;
  const canChooseQuantity = hasChosen && (preOrderReady || (stock ?? 0) > 0);
  const canDirectCheckout =
    checkoutEnabled &&
    product.currency_code.toUpperCase() === "NGN" &&
    verification === "verified" &&
    canChooseQuantity &&
    (!preOrder || preOrderReady) &&
    !product.variantsUnverified;

  useEffect(() => {
    setQuantity(1);
  }, [selectedVariant?.id, stock]);

  /**
   * Nothing reaches the cart unless the customer has made every required
   * choice. We never pick a size or colour for them.
   */
  function handleAddToCart(): boolean {
    if (preOrder && !preOrderReady) {
      setAddBlocked("Pre-Order is currently unavailable for this item. Please check back soon.");
      return false;
    }
    // Unverifiable variant data (Phase 8): never let a database permission
    // failure make a required-option product purchasable without a valid choice.
    if (product.variantsUnverified) {
      setAddBlocked(
        "This item's colour/size options can't be verified right now, so it can't be added to the bag.",
      );
      return false;
    }
    if (!usesCombinations) {
      if (product.variants.length && !selectedVariant) {
        setAddBlocked("Choose an option to continue.");
        return false;
      }
      if (!preOrderReady && (stock ?? 0) <= 0) {
        setAddBlocked("This product is out of stock right now.");
        return false;
      }
      setAddBlocked(null);
      return true;
    }
    const result = evaluateSelection(product, options);
    if (!result.canAdd) {
      setInvalidKeys(
        result.missing.length
          ? groups.filter((group) => !options[group.key]?.trim()).map((group) => group.key)
          : [],
      );
      setAddBlocked(result.message);
      return false;
    }
    setInvalidKeys([]);
    setAddBlocked(null);
    return true;
  }

  function handleOptionChange(next: VariantOptions) {
    setOptions(next);
    setAddBlocked(null);
    // Clear the error flag for any group the customer has now answered.
    setInvalidKeys((current) => current.filter((key) => !next[key]?.trim()));
    // Stage 1 Part 4D — announce colour choices so the gallery can glide to a
    // genuine image of that colour when one exists. Purely presentational:
    // selection state, stock validation and the cart payload are untouched.
    for (const group of groups) {
      if (!group.isColour) continue;
      const value = next[group.key]?.trim();
      if (value && value !== options[group.key]?.trim()) {
        window.dispatchEvent(
          new CustomEvent<VariantColourChangeDetail>(VARIANT_COLOUR_CHANGE_EVENT, {
            detail: { colourValue: value },
          }),
        );
      }
    }
  }

  async function handleQuickCheckout(plan: PaymentPlan) {
    if (buyingPlan) return;
    if (!handleAddToCart()) return;
    setBuyingPlan(plan);
    const added = await addItem(product, quantity, selectedVariant);
    setBuyingPlan(null);
    if (added) router.push(`/checkout?plan=${plan}`);
  }

  function availabilityText() {
    if (preOrder && !preOrderReady)
      return "Pre-Order is currently unavailable — paused or not accepting new orders";
    if (preOrderReady) return "Available for Pre-Order";
    if (product.variantsUnverified) return "Option availability could not be verified";
    if (!baseAvailable) return "Out of stock right now";
    if (usesCombinations && !selectedVariant && selection.missing.length) {
      return selection.missing.length === 1
        ? `Select a ${selection.missing[0].toLowerCase()} to see stock`
        : `Select ${selection.missing.map((label) => label.toLowerCase()).join(" and ")} to see stock`;
    }
    if (selectedVariant) {
      if (stock === 0) return "This option is unavailable";
      if (stock !== null && stock <= 5) return `Only ${stock} left in stock`;
      return `${stock} available — tested before dispatch`;
    }
    if (product.variants.length) return "Choose your option above to see stock";
    if (product.stock_quantity <= 5) return `Only ${product.stock_quantity} left in stock`;
    return `${product.stock_quantity} available — tested before dispatch`;
  }

  const isLowStock = stock !== null && stock > 0 && stock <= 5;
  const whatsappOrderHref = formatWhatsAppHref(
    storeSettings.whatsappNumber,
    `Hello NEXTVO, I want to order ${product.name}${
      selectedVariant ? ` (${variantSummary(selectedVariant)})` : ""
    } — ${formatPrice(selectedPrice, product.currency_code)} × ${quantity}.`,
  );

  const addNode =
    preOrder && !preOrderReady ? (
      <button type="button" className="button button-outline add-button" disabled>
        <ShoppingBag size={16} /> Pre-Order paused or unavailable
      </button>
    ) : !baseAvailable ? (
      <button type="button" className="button button-outline add-button" disabled>
        <ShoppingBag size={16} /> Out of stock
      </button>
    ) : !hasChosen ? (
      <button
        type="button"
        className="button button-outline add-button"
        onClick={() => void handleAddToCart()}
      >
        <ShoppingBag size={16} /> Choose an option
      </button>
    ) : (
      <AddToCartButton
        product={product}
        selectedVariant={selectedVariant}
        quantity={quantity}
        actionLabel={preOrderReady ? "Pre-Order Now" : "Add to Bag"}
        beforeAdd={handleAddToCart}
      />
    );
  // Sticky mobile bar: Add to bag beside Buy now (or Pre-order now). Buy now uses the
  // same handler as Pay Now, so the account gate, pre-order acknowledgement and checkout
  // run exactly as on the cart path.
  // Buy now needs a valid selection, a verified bag and a purchasable item. It does not
  // depend on checkoutEnabled: /checkout shows the closed state itself and creates nothing.
  const buyNowDisabled =
    buyingPlan !== null ||
    !canChooseQuantity ||
    verification !== "verified" ||
    product.variantsUnverified === true;
  const barAddNode =
    (preOrder && !preOrderReady) || !baseAvailable ? (
      addNode
    ) : !hasChosen ? (
      <button
        type="button"
        className="button button-outline add-button"
        onClick={() => void handleAddToCart()}
      >
        <ShoppingBag size={16} /> Choose option
      </button>
    ) : (
      <AddToCartButton
        product={product}
        selectedVariant={selectedVariant}
        quantity={quantity}
        actionLabel="Add to bag"
        beforeAdd={handleAddToCart}
      />
    );

  return (
    <div className="purchase-panel">
      <div className="detail-price">
        <strong>{formatPrice(selectedPrice, product.currency_code)}</strong>
        {onSale && comparePrice !== null && <del>{formatPrice(comparePrice, product.currency_code)}</del>}
      </div>

      {promo.active && promo.remainingSpots > 0 && (
        <div className="pdp-first20-pill">
          <Sparkles size={14} aria-hidden="true" />
          <span>
            <strong>
              First {promo.limit} Orders Offer ({promo.remainingSpots} left):
            </strong>{" "}
            {promo.freeIbadanDelivery ? "Free Ibadan Delivery" : "Fast Ibadan Dispatch"}
            {promo.giftLabel ? ` + ${promo.giftLabel}` : ""}
          </span>
        </div>
      )}

      {preOrder && (
        <div className={`preorder-banner ${preOrderReady ? "" : "preorder-banner-blocked"}`} role="status">
          <div className="preorder-banner-head">
            <span className="preorder-banner-title">PRE-ORDER</span>
            <span className="preorder-banner-flag">
              {preOrderReady ? "Ships from Overseas" : "Pre-order paused"}
            </span>
          </div>
          {preOrderConfig ? (
            <>
              {preOrderEstimateDays && (
                <p className="preorder-banner-estimate">
                  Estimated delivery: {preOrderEstimateDays.min}–{preOrderEstimateDays.max} days.
                </p>
              )}
              <p className="preorder-banner-message">
                {preOrderConfig.preorderMessage.trim() || PRE_ORDER_FALLBACK_MESSAGE}
              </p>
              <details className="preorder-product-explanation">
                <summary>How this pre-order works</summary>
                <p>{PRE_ORDER_PRODUCT_PAGE_COPY.sourcing}</p>
                <p>{PRE_ORDER_PRODUCT_PAGE_COPY.shipping}</p>
                <p>{PRE_ORDER_PRODUCT_PAGE_COPY.localDelivery}</p>
                <p>{PRE_ORDER_PRODUCT_PAGE_COPY.market}</p>
              </details>
              {!preOrderReady && (
                <p className="preorder-banner-message">
                  Pre-Order is currently unavailable — this pre-order is paused and is not accepting new
                  orders. Please check back soon or contact us for availability.
                </p>
              )}
              {deliveryRange && <p className="preorder-banner-range">{formatDeliveryRange(deliveryRange)}</p>}
              <p className="preorder-banner-range">{PRE_ORDER_DISCLOSURE}</p>
              <p className="preorder-banner-range">{PRE_ORDER_PAYMENT_DISCLOSURE}</p>
            </>
          ) : (
            <p className="preorder-banner-message">
              Pre-Order configuration is unavailable. This item cannot be purchased until the configuration is
              verified.
            </p>
          )}
          <p className="preorder-banner-range">
            <Link href="/pre-order">How Pre-Orders work</Link>
          </p>
        </div>
      )}

      {!product.variantsUnverified && (
        <VariantSelector
          product={product}
          options={options}
          onChange={handleOptionChange}
          invalidKeys={invalidKeys}
          simpleVariantId={simpleVariant}
          onSimpleVariantChange={(variantId) => {
            setSimpleVariant(variantId);
            setAddBlocked(null);
          }}
        />
      )}

      {addBlocked && (
        <p className="variant-blocked" role="alert">
          {addBlocked}
        </p>
      )}

      <p
        className={`availability ${
          !preOrderReady && (stock === 0 || !baseAvailable) ? "availability-out" : ""
        } ${isLowStock ? "availability-low" : ""}`.trim()}
        role="status"
      >
        {availabilityText()}
      </p>

      {preOrderReady ? (
        <StockBar stock={quantity} maxStock={20} label={`Up to 20 per order · ${quantity} of 20 selected`} />
      ) : !preOrder && stock !== null ? (
        <StockBar stock={stock} maxStock={Math.max(20, stock)} />
      ) : null}

      {canChooseQuantity && (
        <div className="quantity-picker" aria-label="Quantity">
          <span>Quantity</span>
          <div>
            <button
              type="button"
              aria-label="Decrease quantity"
              disabled={quantity <= 1}
              onClick={() => setQuantity((value) => Math.max(1, value - 1))}
            >
              <Minus size={15} />
            </button>
            <output aria-live="polite">{quantity}</output>
            <button
              type="button"
              aria-label="Increase quantity"
              disabled={quantity >= maxQuantity || maxQuantity === 0}
              onClick={() => setQuantity((value) => Math.min(maxQuantity, value + 1))}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Inline purchase controls (desktop). On mobile the sticky bar below replaces them. */}
      <div className="pdp-inline-purchase">
        <div className="pdp-checkout-stack">
          {checkoutEnabled && product.currency_code.toUpperCase() === "NGN" ? (
            <div className="pdp-two-pay-grid">
              <button
                type="button"
                className="button button-dark"
                disabled={!canDirectCheckout || buyingPlan !== null}
                onClick={() => void handleQuickCheckout("pay_now")}
              >
                {buyingPlan === "pay_now" ? (
                  "Opening Checkout…"
                ) : (
                  <>
                    Pay Now <ArrowRight size={15} />
                  </>
                )}
              </button>

              {storeSettings.podEnabled && !preOrder && (
                <button
                  type="button"
                  className="button pdp-pod-btn"
                  disabled={!canDirectCheckout || buyingPlan !== null}
                  onClick={() => void handleQuickCheckout("pay_on_delivery")}
                >
                  {buyingPlan === "pay_on_delivery" ? (
                    "Opening POD…"
                  ) : (
                    <>
                      <QrCode size={15} aria-hidden="true" /> Pay on Delivery
                    </>
                  )}
                </button>
              )}
            </div>
          ) : null}

          <div className="pdp-secondary-cta-row">{addNode}</div>
        </div>
      </div>

      <div className="pdp-mobile-bar" role="region" aria-label="Purchase">
        {barAddNode}
        {product.currency_code.toUpperCase() === "NGN" ? (
          <button
            type="button"
            className="button button-dark pdp-mobile-buy"
            disabled={buyNowDisabled || (preOrder && !preOrderReady)}
            onClick={() => void handleQuickCheckout("pay_now")}
          >
            {buyingPlan === "pay_now"
              ? "Opening checkout…"
              : preOrder
                ? preOrderReady
                  ? "Pre-order now"
                  : "Pre-order paused"
                : "Buy now"}
          </button>
        ) : null}
      </div>

      <p className="pdp-whatsapp-help">
        Need help?{" "}
        <a href={whatsappOrderHref} target="_blank" rel="noopener noreferrer">
          Chat with NEXTVO on WhatsApp
        </a>
      </p>

      {storeSettings.podEnabled && !preOrder && (
        <p className="pdp-pod-explainer">
          <Eye size={14} aria-hidden="true" /> <strong>Pay on Delivery (Ibadan / Oyo):</strong> Confirm with a{" "}
          <strong>{formatPrice(storeSettings.commitmentFeeIbadanNgn, "NGN")}</strong> commitment fee
          (subtracted from your total!), inspect your item when our rider arrives, and pay the remaining
          balance via Paystack QR code.
        </p>
      )}

      <div className="pdp-utility-row">
        <WishlistButton product={product} />
        <ShareProductButton productName={product.name} slug={product.slug} />
      </div>

      {/* Ibadan vs Outside Ibadan Clear Delivery Speed Box — local delivery
          promises never apply to overseas pre-order items. */}
      {!preOrder && (
        <>
          <div className="pdp-ibadan-speed-card">
            <div className="pdp-speed-row">
              <Clock size={16} aria-hidden="true" />
              <div>
                <strong>Ibadan Local Dispatch ({storeSettings.storeLocation})</strong>
                <p>{storeSettings.ibadanSameDayNote}</p>
              </div>
            </div>
            <div className="pdp-speed-row">
              <Truck size={16} aria-hidden="true" />
              <div>
                <strong>Outside Ibadan (Nationwide)</strong>
                <p>{storeSettings.outsideIbadanDeliveryNote}</p>
              </div>
            </div>
          </div>

          {product.currency_code.toUpperCase() === "NGN" && (
            <DeliveryEstimator subtotalNgn={selectedPrice * quantity} />
          )}
        </>
      )}

      <div className="pdp-warranty-strip">
        <div>
          <RotateCcw size={15} aria-hidden="true" />
          <span>
            <strong>
              {storeSettings.returnWindowDaysMin}–{storeSettings.returnWindowDaysMax} Days Faulty Replacement:
            </strong>{" "}
            Send a short fault video on WhatsApp ({storeSettings.whatsappNumber}) for fast return or exchange.
          </span>
        </div>
        <div>
          <ShieldCheck size={15} aria-hidden="true" />
          <span>
            <strong>Paystack Secured:</strong> Card, One-Time Transfer, or USSD — safe & private under{" "}
            <strong>NEXTVO</strong>.
          </span>
        </div>
      </div>

      <p className="pdp-policy-links">
        Read full <Link href="/shipping">Shipping info</Link> and{" "}
        <Link href="/returns">
          {storeSettings.returnWindowDaysMin}–{storeSettings.returnWindowDaysMax} Day Returns
        </Link>
        .
      </p>
    </div>
  );
}

/**
 * Stock progress bar for in-stock items. Uses the real stock count only; pre-orders
 * have no physical stock to show, so the bar is not rendered for them.
 */
function StockBar({ stock, maxStock, label }: { stock: number; maxStock: number; label?: string }) {
  const empty = stock <= 0;
  const low = !empty && stock <= 5;
  const pct = empty ? 0 : Math.max(6, Math.min(100, (stock / Math.max(maxStock, 1)) * 100));
  return (
    <div className="stock-bar" aria-hidden={label ? undefined : "true"}>
      {label && <p className="stock-bar-label">{label}</p>}
      <div className="stock-bar-track">
        <div
          className={`stock-bar-fill ${empty ? "is-empty" : low ? "is-low" : "is-ok"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

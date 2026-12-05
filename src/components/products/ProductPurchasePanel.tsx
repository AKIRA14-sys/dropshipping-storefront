"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Clock,
  Eye,
  MessageCircle,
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
import { DeliveryEstimator } from "@/components/products/DeliveryEstimator";
import { ShareProductButton } from "@/components/products/ShareProductButton";
import { WishlistButton } from "@/components/products/WishlistButton";
import { useCart } from "@/context/CartContext";
import { DEFAULT_PROMO_RUNTIME, DEFAULT_STORE_SETTINGS, formatWhatsAppHref } from "@/lib/store-settings";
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
  const [options, setOptions] = useState<Record<string, string>>({});
  const [simpleVariant, setSimpleVariant] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [buyingPlan, setBuyingPlan] = useState<PaymentPlan | null>(null);

  const optionKeys = useMemo(
    () => [...new Set(product.variants.flatMap((variant) => Object.keys(variant.options)))],
    [product.variants],
  );
  const selectedVariant: ProductVariant | null = optionKeys.length
    ? (product.variants.find((variant) =>
        optionKeys.every((key) => options[key] && variant.options[key] === options[key]),
      ) ?? null)
    : product.variants.length
      ? (product.variants.find((variant) => variant.id === simpleVariant) ?? null)
      : null;
  const baseAvailable = product.variants.length
    ? product.variants.some((variant) => variant.stock_quantity > 0)
    : product.stock_quantity > 0;
  const selectedPrice = selectedVariant?.price_ngn ?? product.price_ngn;
  const comparePrice =
    selectedVariant?.price_ngn === null || selectedVariant?.price_ngn === undefined
      ? product.compare_at_price_ngn
      : null;
  const stock = selectedVariant?.stock_quantity ?? (product.variants.length ? null : product.stock_quantity);
  const onSale = comparePrice !== null && comparePrice > selectedPrice;
  const maxQuantity = stock === null ? 0 : Math.min(20, stock);
  const canChooseQuantity = product.variants.length === 0 || selectedVariant !== null;
  const canDirectCheckout =
    checkoutEnabled &&
    product.currency_code.toUpperCase() === "NGN" &&
    verification === "verified" &&
    canChooseQuantity &&
    (stock ?? 0) > 0;

  useEffect(() => {
    setQuantity(1);
  }, [selectedVariant?.id, stock]);

  async function handleQuickCheckout(plan: PaymentPlan) {
    if (!canDirectCheckout || buyingPlan) return;
    setBuyingPlan(plan);
    const added = await addItem(product, quantity, selectedVariant);
    setBuyingPlan(null);
    if (added) router.push(`/checkout?plan=${plan}`);
  }

  function availabilityText() {
    if (!baseAvailable) return "Out of stock right now";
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
    `Hello NEXTVO, I want to order ${product.name}${selectedVariant ? ` (${selectedVariant.label})` : ""} — ${formatPrice(selectedPrice, product.currency_code)} × ${quantity}.`,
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

      {product.variants.length > 0 &&
        (optionKeys.length ? (
          optionKeys.map((key) => {
            const values = [
              ...new Set(product.variants.map((variant) => variant.options[key]).filter(Boolean)),
            ];
            const label = key.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
            return (
              <label className="form-field variant-field" key={key}>
                <span>{label}</span>
                <select
                  value={options[key] ?? ""}
                  onChange={(event) => setOptions((current) => ({ ...current, [key]: event.target.value }))}
                >
                  <option value="">Choose {label.toLowerCase()}</option>
                  {values.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
            );
          })
        ) : (
          <label className="form-field variant-field">
            <span>Option</span>
            <select value={simpleVariant} onChange={(event) => setSimpleVariant(event.target.value)}>
              <option value="">Choose an option</option>
              {product.variants.map((variant) => (
                <option key={variant.id} value={variant.id} disabled={variant.stock_quantity <= 0}>
                  {variant.label}
                  {variant.stock_quantity <= 0 ? " · unavailable" : ""}
                </option>
              ))}
            </select>
          </label>
        ))}

      <p
        className={`availability ${stock === 0 || !baseAvailable ? "availability-out" : ""} ${
          isLowStock ? "availability-low" : ""
        }`.trim()}
        role="status"
      >
        {availabilityText()}
      </p>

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

      {/* Two Ways to Pay + Add to Cart + WhatsApp Order */}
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

            {storeSettings.podEnabled && (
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

        <div className="pdp-secondary-cta-row">
          {product.variants.length > 0 && !selectedVariant ? (
            <button type="button" className="button button-outline add-button" disabled>
              <ShoppingBag size={16} /> Choose an option above
            </button>
          ) : (
            <AddToCartButton
              product={product}
              selectedVariant={selectedVariant}
              quantity={quantity}
              actionLabel="Add to Bag"
            />
          )}

          <a
            href={whatsappOrderHref}
            target="_blank"
            rel="noopener noreferrer"
            className="button whatsapp-solid-btn"
          >
            <MessageCircle size={16} aria-hidden="true" /> Order on WhatsApp
          </a>
        </div>
      </div>

      {storeSettings.podEnabled && (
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

      {/* Ibadan vs Outside Ibadan Clear Delivery Speed Box */}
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

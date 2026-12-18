"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, ImageOff, Minus, Plus, ShoppingBag, Trash2, X } from "lucide-react";
import { useCart } from "@/context/CartContext";
import { FulfilmentNotice } from "@/components/cart/FulfilmentNotice";
import { lineAvailableStock, linePrice } from "@/lib/cart-utils";
import { lowestFreeShippingThreshold } from "@/lib/shipping";
import { formatPrice } from "@/lib/utils";
import { ProductCardImage } from "@/components/products/ProductCardImage";
import type { CheckoutRuntimeStatus } from "@/types/shipping";

interface AddedToastDetail {
  productName: string;
  variantLabel: string | null;
  quantity: number;
  imageUrl: string | null;
}

const HISTORY_STATE_KEY = "storefrontCartDrawer";

export function CartDrawer() {
  const { items, itemCount, currencySubtotals, setQuantity, removeItem } = useCart();
  // The drawer ALWAYS starts closed. Item persistence lives in CartContext and
  // is deliberately kept separate from this open/closed state.
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<AddedToastDetail | null>(null);
  const [runtime, setRuntime] = useState<CheckoutRuntimeStatus | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const historyEntryRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    let cancelled = false;
    fetch("/api/shipping/zones")
      .then((res) => (res.ok ? (res.json() as Promise<CheckoutRuntimeStatus>) : null))
      .then((data) => {
        if (!cancelled && data) setRuntime(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let toastTimer: number | undefined;

    const handleOpenDrawer = () => {
      setToast(null);
      setOpen(true);
    };

    const handleItemAdded = (event: Event) => {
      const custom = event as CustomEvent<AddedToastDetail>;
      if (!custom.detail?.productName) return;
      setToast(custom.detail);
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => setToast(null), 4800);
    };

    window.addEventListener("storefront:open-cart-drawer", handleOpenDrawer);
    window.addEventListener("storefront:cart-item-added", handleItemAdded);
    return () => {
      window.clearTimeout(toastTimer);
      window.removeEventListener("storefront:open-cart-drawer", handleOpenDrawer);
      window.removeEventListener("storefront:cart-item-added", handleItemAdded);
    };
  }, []);

  // Body scroll lock. Compensating for the removed scrollbar keeps the page
  // from shifting sideways on desktop when the drawer opens.
  useEffect(() => {
    if (!open) return;
    const { body, documentElement } = document;
    const prevOverflow = body.style.overflow;
    const prevPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - documentElement.clientWidth;
    body.style.overflow = "hidden";
    if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`;
    return () => {
      body.style.overflow = prevOverflow;
      body.style.paddingRight = prevPaddingRight;
    };
  }, [open]);

  // Escape closes; focus moves into the drawer on open and back to the trigger
  // on close.
  useEffect(() => {
    if (!open) {
      restoreFocusRef.current?.focus?.({ preventScroll: true });
      restoreFocusRef.current = null;
      return;
    }
    const active = document.activeElement;
    restoreFocusRef.current = active instanceof HTMLElement ? active : null;
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus({ preventScroll: true }));

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("storefront:close-cart-drawer"));
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const focusable = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Android/browser Back closes the drawer instead of leaving the page. One
  // sentinel history entry is pushed while open and always consumed on close,
  // so normal navigation is never trapped.
  useEffect(() => {
    if (!open) return;

    if (!historyEntryRef.current) {
      historyEntryRef.current = true;
      window.history.pushState({ ...(window.history.state ?? {}), [HISTORY_STATE_KEY]: true }, "");
    }

    const onPopState = () => {
      if (!openRef.current) return;
      // The user pressed Back while the drawer was open: consume the entry and
      // close the drawer without breaking the page they were viewing.
      historyEntryRef.current = false;
      setOpen(false);
    };

    const onExternalClose = () => {
      if (!openRef.current) return;
      if (historyEntryRef.current) {
        historyEntryRef.current = false;
        window.history.back();
      }
      setOpen(false);
    };

    window.addEventListener("popstate", onPopState);
    window.addEventListener("storefront:close-cart-drawer", onExternalClose);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("storefront:close-cart-drawer", onExternalClose);
    };
  }, [open]);

  const ngnOnly = currencySubtotals.length === 1 && currencySubtotals[0]?.currencyCode === "NGN";
  const ngnSubtotal = ngnOnly ? currencySubtotals[0].amount : 0;
  const freeThreshold =
    runtime && runtime.shippingZones.length > 0 ? lowestFreeShippingThreshold(runtime.shippingZones) : null;
  const remainingForFree =
    freeThreshold !== null && ngnOnly ? Math.max(0, freeThreshold - ngnSubtotal) : null;
  const progressPct =
    freeThreshold && freeThreshold > 0 && ngnOnly
      ? Math.min(100, Math.round((ngnSubtotal / freeThreshold) * 100))
      : 0;

  return (
    <>
      {toast && !open && (
        <div className="cart-added-toast" role="status" aria-live="polite">
          <div className="cart-toast-body">
            <span className="cart-toast-check" aria-hidden="true">
              <CheckCircle2 size={18} />
            </span>
            <div className="cart-toast-copy">
              <strong>Added to your bag</strong>
              <span>
                {toast.productName}
                {toast.variantLabel ? ` · ${toast.variantLabel}` : ""}
              </span>
            </div>
            <button
              type="button"
              className="cart-toast-dismiss"
              aria-label="Dismiss notification"
              onClick={() => setToast(null)}
            >
              <X size={15} />
            </button>
          </div>
          <div className="cart-toast-actions">
            <button
              type="button"
              className="button button-outline button-compact"
              onClick={() => {
                setToast(null);
                setOpen(true);
              }}
            >
              View Bag ({itemCount})
            </button>
            <Link
              href="/checkout"
              className="button button-dark button-compact"
              onClick={() => setToast(null)}
            >
              Checkout <ArrowRight size={14} />
            </Link>
          </div>
        </div>
      )}

      <button
        type="button"
        className={`mini-cart-backdrop ${open ? "is-visible" : ""}`}
        aria-label="Close mini bag"
        tabIndex={open ? 0 : -1}
        onClick={() => setOpen(false)}
      />

      <aside
        ref={drawerRef}
        className={`mini-cart-drawer ${open ? "is-open" : ""}`}
        role="dialog"
        aria-modal={open}
        aria-hidden={!open}
        aria-label="Shopping bag"
        inert={!open}
      >
        <div className="mini-cart-header">
          <div className="mini-cart-title">
            <ShoppingBag size={19} aria-hidden="true" />
            <h2>Your Bag</h2>
            <span className="mini-cart-badge">{itemCount}</span>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="mini-cart-close"
            aria-label="Close mini bag"
            onClick={() => window.dispatchEvent(new CustomEvent("storefront:close-cart-drawer"))}
          >
            <X size={19} />
          </button>
        </div>

        {freeThreshold !== null && ngnOnly && items.length > 0 && (
          <div className="mini-cart-shipping-bar">
            {remainingForFree === 0 ? (
              <p className="free-shipping-unlocked">
                <CheckCircle2 size={14} /> Eligible for free delivery on qualifying zones!
              </p>
            ) : (
              <p>
                Add <strong>{formatPrice(remainingForFree ?? 0, "NGN")}</strong> more for free delivery on
                qualifying zones
              </p>
            )}
            <div className="free-shipping-track" aria-hidden="true">
              <span style={{ width: `${progressPct}%` }} />
            </div>
          </div>
        )}

        <div className="mini-cart-items">
          {items.length === 0 ? (
            <div className="mini-cart-empty">
              <div className="mini-cart-empty-icon" aria-hidden="true">
                <ShoppingBag size={28} />
              </div>
              <h3>Your bag is empty</h3>
              <p>Browse verified departments and add favourites to check out in seconds.</p>
              <Link href="/shop" className="button button-dark" onClick={() => setOpen(false)}>
                Explore Store <ArrowRight size={15} />
              </Link>
            </div>
          ) : (
            items.map((line) => {
              const unit = linePrice(line);
              const maxQty = Math.min(20, Math.max(1, lineAvailableStock(line)));
              const thumb = line.product.card_image_url || line.product.image_url;
              return (
                <div className="mini-cart-line" key={`${line.product.id}:${line.variantKey}`}>
                  <Link
                    href={`/products/${line.product.slug}`}
                    className="mini-cart-thumb"
                    onClick={() => setOpen(false)}
                  >
                    {thumb ? (
                      <ProductCardImage
                        src={thumb}
                        fallbackSrc={line.product.image_url}
                        alt={line.product.name}
                        sizes="72px"
                        className="product-image"
                      />
                    ) : (
                      <span className="mini-cart-thumb-fallback">
                        <ImageOff size={18} aria-hidden="true" />
                      </span>
                    )}
                  </Link>
                  <div className="mini-cart-line-body">
                    <div className="mini-cart-line-top">
                      <Link
                        href={`/products/${line.product.slug}`}
                        className="mini-cart-line-name"
                        onClick={() => setOpen(false)}
                      >
                        {line.product.name}
                      </Link>
                      <button
                        type="button"
                        className="mini-cart-remove"
                        aria-label={`Remove ${line.product.name}`}
                        onClick={() => removeItem(line.product.id, line.variantId)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {line.options.length > 0 ? (
                      <span className="mini-cart-variant">
                        {line.options.map((option) => `${option.label}: ${option.value}`).join(" · ")}
                      </span>
                    ) : (
                      line.variantLabel && <span className="mini-cart-variant">{line.variantLabel}</span>
                    )}
                    <div className="mini-cart-line-bottom">
                      <div className="mini-cart-stepper">
                        <button
                          type="button"
                          aria-label={`Decrease quantity of ${line.product.name}`}
                          onClick={() =>
                            line.quantity <= 1
                              ? removeItem(line.product.id, line.variantId)
                              : setQuantity(line.product.id, line.quantity - 1, line.variantId)
                          }
                        >
                          <Minus size={12} />
                        </button>
                        <span>{line.quantity}</span>
                        <button
                          type="button"
                          aria-label={`Increase quantity of ${line.product.name}`}
                          disabled={line.quantity >= maxQty}
                          onClick={() => setQuantity(line.product.id, line.quantity + 1, line.variantId)}
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                      <strong>{formatPrice(unit * line.quantity, line.product.currency_code)}</strong>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {items.length > 0 && (
          <div className="mini-cart-footer">
            {currencySubtotals.map((sub) => (
              <div className="mini-cart-subtotal" key={sub.currencyCode}>
                <span>{currencySubtotals.length > 1 ? `Subtotal (${sub.currencyCode})` : "Subtotal"}</span>
                <strong>{formatPrice(sub.amount, sub.currencyCode)}</strong>
              </div>
            ))}
            <FulfilmentNotice lines={items} />
            <p className="mini-cart-note">State delivery fee is calculated at checkout before payment.</p>
            <div className="mini-cart-cta-stack">
              <Link href="/checkout" className="button button-dark" onClick={() => setOpen(false)}>
                Proceed to Checkout <ArrowRight size={15} />
              </Link>
              <Link href="/cart" className="button button-outline" onClick={() => setOpen(false)}>
                View Full Bag
              </Link>
            </div>
          </div>
        )}
      </aside>
    </>
  );
}

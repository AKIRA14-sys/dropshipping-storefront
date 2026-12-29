"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  buildPreOrderAckText,
  PRE_ORDER_DISCLOSURE,
  PRE_ORDER_PAYMENT_DISCLOSURE,
} from "@/lib/preorder-contract";
import { productCanPreorder, productIsPreorder } from "@/lib/catalog-helpers";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  Gift,
  Lock,
  LockKeyhole,
  MapPin,
  QrCode,
  ShieldCheck,
  Sparkles,
  Truck,
  Video,
} from "lucide-react";
import { AccountGate } from "@/components/auth/AuthForms";
import { useAuth } from "@/context/AuthContext";
import { useCart } from "@/context/CartContext";
import { linePrice } from "@/lib/cart-utils";
import { readAssistantDeviceToken } from "@/lib/nezuko-client";
import { calculateShippingQuote, NIGERIA_STATES, splitCheckoutDeliveryQuotes } from "@/lib/shipping";
import {
  calculateOrderPaymentBreakdown,
  DEFAULT_PROMO_RUNTIME,
  DEFAULT_STORE_SETTINGS,
  isPodAvailableForLocation,
} from "@/lib/store-settings";
import { formatPrice } from "@/lib/utils";
import type { CheckoutRuntimeStatus } from "@/types/shipping";
import type { PaymentPlan } from "@/types/store-settings";
import type { Product } from "@/types/product";

function preOrderAckTextForProduct(product: Product): string {
  const info = product.fulfilment;
  if (!productCanPreorder(product) || info?.minDeliveryDays == null || info.maxDeliveryDays == null) return "";
  return buildPreOrderAckText(info.minDeliveryDays, info.maxDeliveryDays);
}

interface SavedAddress {
  id: string;
  label: string;
  recipient_name: string;
  phone: string;
  address_line_1: string;
  address_line_2: string;
  city: string;
  state_region: string;
  postal_code: string;
  country_code: string;
  is_default: boolean;
}

export function CheckoutForm({ status }: { status: CheckoutRuntimeStatus }) {
  const { client, user } = useAuth();
  const userId = user?.id ?? null;
  const { items, currencySubtotals, verification } = useCart();

  const settings = status.storeSettings ?? DEFAULT_STORE_SETTINGS;
  const promo = status.promo ?? DEFAULT_PROMO_RUNTIME;

  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>("new");
  const [recipientName, setRecipientName] = useState("");
  const [phone, setPhone] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [city, setCity] = useState("Ibadan");
  const [stateRegion, setStateRegion] = useState("Oyo");
  const [postalCode, setPostalCode] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [paymentPlan, setPaymentPlan] = useState<PaymentPlan>("pay_now");
  const [requestTestVideo, setRequestTestVideo] = useState(false);
  const [saveAddress, setSaveAddress] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Pre-order acknowledgement (Part 2.4): one mandatory confirmation per
  // pre-order line. The server re-validates this before any payable order
  // exists; the checkbox is the customer-facing half of the same gate.
  const preOrderLines = items.filter((line) => productIsPreorder(line.product));
  const preOrderAckKey = (line: (typeof items)[number]) => `${line.product.id}:${line.variantId ?? ""}`;
  const [preOrderAcks, setPreOrderAcks] = useState<Record<string, boolean>>({});
  const preOrderAckComplete =
    preOrderLines.length === 0 ||
    (preOrderLines.every((line) => productCanPreorder(line.product)) &&
      preOrderLines.every((line) => preOrderAcks[preOrderAckKey(line)] === true));

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("plan") === "pay_on_delivery") {
        setPaymentPlan("pay_on_delivery");
      } else if (params.get("plan") === "pay_now") {
        setPaymentPlan("pay_now");
      }
      const savedState = window.localStorage.getItem("storefront.preferred-state.v1");
      if (savedState && (NIGERIA_STATES as readonly string[]).includes(savedState)) {
        setStateRegion(savedState);
        if (savedState !== "Oyo") setCity("");
      }
    } catch {
      // ignore storage/search errors
    }
  }, []);

  useEffect(() => {
    if (!status.enabled || !client || !userId) return;
    let cancelled = false;

    async function loadAccountDefaults() {
      const [addressRes, profileRes] = await Promise.all([
        client!
          .from("customer_addresses")
          .select(
            "id,label,recipient_name,phone,address_line_1,address_line_2,city,state_region,postal_code,country_code,is_default",
          )
          .eq("user_id", userId!)
          .eq("country_code", "NG")
          .order("is_default", { ascending: false })
          .order("created_at", { ascending: false }),
        client!.from("profiles").select("full_name,phone").eq("id", userId!).maybeSingle(),
      ]);

      if (cancelled) return;
      const ngAddresses = (addressRes.data ?? []) as SavedAddress[];
      setSavedAddresses(ngAddresses);

      if (ngAddresses.length > 0) {
        const preferred = ngAddresses.find((item) => item.is_default) ?? ngAddresses[0];
        setSelectedAddressId(preferred.id);
        setRecipientName(preferred.recipient_name);
        setPhone(preferred.phone);
        setAddressLine1(preferred.address_line_1);
        setAddressLine2(preferred.address_line_2 || "");
        setCity(preferred.city);
        setStateRegion(preferred.state_region || "Oyo");
        setPostalCode(preferred.postal_code || "");
      } else if (profileRes.data) {
        setRecipientName(profileRes.data.full_name || "");
        setPhone(profileRes.data.phone || "");
      }
    }

    void loadAccountDefaults();
    return () => {
      cancelled = true;
    };
  }, [status.enabled, client, userId]);

  // Pay on Delivery settles the whole order on delivery, which cannot represent a
  // Pre-Order item's separate later delivery fee. Carts with Pre-Order lines must pay now.
  const podEligible = isPodAvailableForLocation(settings, stateRegion) && preOrderLines.length === 0;

  useEffect(() => {
    if (paymentPlan === "pay_on_delivery" && !podEligible) {
      setPaymentPlan("pay_now");
    }
  }, [paymentPlan, podEligible]);

  function applySavedAddress(id: string) {
    setSelectedAddressId(id);
    if (id === "new") return;
    const match = savedAddresses.find((item) => item.id === id);
    if (!match) return;
    setRecipientName(match.recipient_name);
    setPhone(match.phone);
    setAddressLine1(match.address_line_1);
    setAddressLine2(match.address_line_2 || "");
    setCity(match.city);
    setStateRegion(match.state_region);
    setPostalCode(match.postal_code || "");
    setSaveAddress(false);
  }

  const nonNgnItems = useMemo(
    () => items.filter((line) => line.product.currency_code.toUpperCase() !== "NGN"),
    [items],
  );
  const ngnSubtotal = useMemo(
    () =>
      items.reduce(
        (sum, line) =>
          line.product.currency_code.toUpperCase() === "NGN" ? sum + linePrice(line) * line.quantity : sum,
        0,
      ),
    [items],
  );
  // Zone-level quote on the full cart: only used to confirm delivery is configured
  // and to show the estimate window. Charges are per parcel, below.
  const shippingQuote = useMemo(
    () => calculateShippingQuote(status.shippingZones, stateRegion, ngnSubtotal, "NG"),
    [status.shippingZones, stateRegion, ngnSubtotal],
  );
  const preOrderSubtotal = useMemo(
    () =>
      items.reduce(
        (sum, line) =>
          line.product.currency_code.toUpperCase() === "NGN" && productIsPreorder(line.product)
            ? sum + linePrice(line) * line.quantity
            : sum,
        0,
      ),
    [items],
  );
  const inStockSubtotal = ngnSubtotal - preOrderSubtotal;
  const deliveryQuotes = useMemo(
    () => splitCheckoutDeliveryQuotes(status.shippingZones, stateRegion, inStockSubtotal, preOrderSubtotal, "NG"),
    [status.shippingZones, stateRegion, inStockSubtotal, preOrderSubtotal],
  );
  // In-stock parcel: the only local delivery fee charged in this checkout total.
  const checkoutQuote = deliveryQuotes.inStockQuote;
  const checkoutShippingFeeNgn = checkoutQuote?.feeNgn ?? 0;

  const breakdown = useMemo(
    () =>
      calculateOrderPaymentBreakdown({
        subtotalNgn: ngnSubtotal,
        baseShippingFeeNgn: checkoutShippingFeeNgn,
        stateRegion,
        city,
        address: `${addressLine1} ${addressLine2}`,
        paymentPlan,
        settings,
        promo,
      }),
    [
      ngnSubtotal,
      checkoutShippingFeeNgn,
      stateRegion,
      city,
      addressLine1,
      addressLine2,
      paymentPlan,
      settings,
      promo,
    ],
  );

  if (verification === "checking") {
    return (
      <p className="checkout-status" role="status">
        Verifying your bag…
      </p>
    );
  }

  if (verification === "unavailable") {
    return (
      <div className="checkout-paused" role="alert">
        <h2>Current prices and availability could not be checked.</h2>
        <p>Nothing has been submitted. Try again later when the catalog is available.</p>
        <Link href="/cart" className="button button-outline">
          <ArrowLeft size={15} /> Return to your bag
        </Link>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="checkout-paused">
        <h2>Your bag is empty.</h2>
        <p>Browse the catalog and save products to your bag. No order has been placed.</p>
        <Link href="/shop" className="button button-dark">
          Browse the store
        </Link>
      </div>
    );
  }

  if (!status.enabled) {
    return (
      <div className="checkout-paused">
        <span className="checkout-lock">
          <LockKeyhole size={20} />
        </span>
        <span className="eyebrow">CHECKOUT IS NOT OPEN</span>
        <h2>Your bag is saved, but orders aren&apos;t being accepted yet.</h2>
        <p>
          No delivery details are collected, no order is created, and no payment is taken. Checkout opens
          automatically once Paystack credentials and active shipping zones are configured.
        </p>
        <div className="checkout-review">
          <h3>Current bag · live catalog values</h3>
          {items.map((line) => (
            <div key={`${line.product.id}:${line.variantKey}`}>
              <span>
                {line.product.name}
                {line.options.length
                  ? ` · ${line.options.map((option) => `${option.label}: ${option.value}`).join(" · ")}`
                  : line.variantLabel
                    ? ` · ${line.variantLabel}`
                    : ""}{" "}
                × {line.quantity}
              </span>
              <strong>{formatPrice(linePrice(line) * line.quantity, line.product.currency_code)}</strong>
            </div>
          ))}
          {currencySubtotals.map((total) => (
            <div className="checkout-review-total" key={total.currencyCode}>
              <span>{currencySubtotals.length > 1 ? `Subtotal (${total.currencyCode})` : "Subtotal"}</span>
              <strong>{formatPrice(total.amount, total.currencyCode)}</strong>
            </div>
          ))}
        </div>
        <div className="checkout-actions">
          <Link href="/cart" className="button button-outline">
            <ArrowLeft size={15} /> Back to bag
          </Link>
          <button className="button button-dark" type="button" disabled>
            Place order · unavailable
          </button>
        </div>
      </div>
    );
  }

  async function handleCheckoutSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || !shippingQuote || nonNgnItems.length > 0) return;
    if (preOrderLines.some((line) => !productCanPreorder(line.product))) {
      setError("A Pre-Order item in your bag is no longer available. Please update your bag.");
      return;
    }
    if (!preOrderAckComplete) {
      setError("Please confirm each Pre-Order acknowledgement before continuing.");
      return;
    }

    // Validate the selection before creating an order or starting payment.
    // Valid pre-orders ignore physical stock, but never variant requirements.
    for (const line of items) {
      if (line.product.variantsUnverified) {
        setError(`We could not verify the options for ${line.product.name}. Please update your bag.`);
        return;
      }
      if (line.product.variants.length > 0 && !line.variantId) {
        setError(`Please choose the available options for ${line.product.name} before checking out.`);
        return;
      }
      if (productIsPreorder(line.product)) continue;
      const stock =
        line.product.variants.find((variant) => variant.id === line.variantId)?.stock_quantity ??
        (line.product.variants.length ? 0 : line.product.stock_quantity);
      if (stock < line.quantity) {
        setError(
          stock <= 0
            ? `${line.product.name}${line.variantLabel ? ` (${line.variantLabel})` : ""} just sold out. Please update your bag.`
            : `Only ${stock} of ${line.product.name}${line.variantLabel ? ` (${line.variantLabel})` : ""} left. Please reduce the quantity.`,
        );
        return;
      }
    }

    setSubmitting(true);
    setError("");
    try {
      const { data: sessionData } = await client.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        setError("Your session expired. Please sign in again to continue.");
        setSubmitting(false);
        return;
      }

      const response = await fetch("/api/orders/create", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          delivery: {
            recipientName,
            phone,
            addressLine1,
            addressLine2,
            city,
            stateRegion,
            postalCode,
            countryCode: "NG",
            deliveryNote,
          },
          paymentPlan: podEligible ? paymentPlan : "pay_now",
          requestTestVideo,
          items: items.map((line) => ({
            productId: line.product.id,
            variantId: line.variantId,
            quantity: line.quantity,
          })),
          ...(preOrderLines.length > 0
            ? {
                preOrder: {
                  acknowledgements: preOrderLines.map((line) => ({
                    productId: line.product.id,
                    variantId: line.variantId,
                    acknowledged: preOrderAcks[preOrderAckKey(line)] === true,
                    ackText: preOrderAckTextForProduct(line.product),
                  })),
                },
              }
            : {}),
          saveAddress: selectedAddressId === "new" && saveAddress,
          deviceToken: readAssistantDeviceToken(),
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        authorizationUrl?: string;
        error?: string;
      } | null;

      if (!response.ok || !payload?.authorizationUrl) {
        setError(
          payload?.error ||
            (response.status === 409
              ? "Some items in your bag need attention. Please review your selections and try again."
              : "Could not start checkout. No payment was taken."),
        );
        setSubmitting(false);
        return;
      }

      window.location.assign(payload.authorizationUrl);
    } catch {
      setError("Network error while preparing checkout. Please check your connection and try again.");
      setSubmitting(false);
    }
  }

  const freeThreshold = checkoutQuote?.freeShippingThresholdNgn ?? null;
  const freeProgressPercent =
    freeThreshold && freeThreshold > 0 ? Math.min(100, Math.round((inStockSubtotal / freeThreshold) * 100)) : 0;
  // Pre-order local fee: shown for information, payable when the order reaches NEXTVO.
  const deferredPreOrderFeeNgn = deliveryQuotes.preOrderQuote
    ? calculateOrderPaymentBreakdown({
        subtotalNgn: preOrderSubtotal,
        baseShippingFeeNgn: deliveryQuotes.preOrderQuote.feeNgn,
        stateRegion,
        city,
        address: `${addressLine1} ${addressLine2}`,
        paymentPlan,
        settings,
        promo,
      }).shippingFeeNgn
    : 0;
  const currentCommitmentHint = breakdown.isIbadan
    ? settings.commitmentFeeIbadanNgn
    : settings.commitmentFeeOutsideNgn;

  return (
    <AccountGate returnTo={`/checkout?plan=${paymentPlan}`}>
      {nonNgnItems.length > 0 ? (
        <div className="checkout-paused" role="alert">
          <h2>NGN checkout only</h2>
          <p>
            Paystack checkout currently accepts NGN listings only. Remove non-NGN items from your cart to
            complete this order.
          </p>
          <Link href="/cart" className="button button-outline">
            <ArrowLeft size={15} /> Edit cart
          </Link>
        </div>
      ) : (
        <form className="checkout-active-grid" onSubmit={handleCheckoutSubmit}>
          <div className="checkout-delivery-panel account-panel">
            {promo.active && promo.remainingSpots > 0 && (
              <div className="checkout-first20-callout" role="status">
                <Sparkles size={16} aria-hidden="true" />
                <div>
                  <strong>
                    First {promo.limit} Orders Offer Active ({promo.remainingSpots} left)!
                  </strong>
                  <p>
                    {promo.freeIbadanDelivery ? "Free delivery inside Ibadan" : "Priority Ibadan dispatch"}
                    {promo.giftLabel ? ` + ${promo.giftLabel}` : ""}.
                  </p>
                </div>
              </div>
            )}

            <div className="account-panel-heading">
              <h2>
                <MapPin size={18} /> 1. Where should NEXTVO deliver?
              </h2>
              <p>
                <strong>Ibadan:</strong> {settings.ibadanSameDayNote} · <strong>Outside Ibadan:</strong>{" "}
                {settings.outsideIbadanDeliveryNote}
              </p>
            </div>

            {savedAddresses.length > 0 && (
              <label className="form-field">
                <span>Saved Nigerian addresses</span>
                <select
                  value={selectedAddressId}
                  onChange={(event) => applySavedAddress(event.target.value)}
                  disabled={submitting}
                >
                  {savedAddresses.map((addr) => (
                    <option key={addr.id} value={addr.id}>
                      {addr.label} — {addr.address_line_1}, {addr.city} ({addr.state_region})
                    </option>
                  ))}
                  <option value="new">+ Enter a different delivery address</option>
                </select>
              </label>
            )}

            <div className="auth-form address-form">
              <label className="form-field">
                <span>Recipient full name</span>
                <input
                  autoComplete="name"
                  value={recipientName}
                  onChange={(event) => setRecipientName(event.target.value)}
                  minLength={2}
                  maxLength={100}
                  required
                  disabled={submitting}
                />
              </label>
              <label className="form-field">
                <span>Phone / WhatsApp number</span>
                <input
                  type="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  minLength={5}
                  maxLength={30}
                  placeholder="e.g. 0807 923 9097"
                  required
                  disabled={submitting}
                />
              </label>
              <label className="form-field address-wide">
                <span>Street address & popular landmark</span>
                <input
                  autoComplete="address-line1"
                  value={addressLine1}
                  onChange={(event) => setAddressLine1(event.target.value)}
                  minLength={5}
                  maxLength={250}
                  placeholder="House number, street, and nearest bus-stop or landmark"
                  required
                  disabled={submitting}
                />
              </label>
              <label className="form-field address-wide">
                <span>Apartment, hostel or junction (optional)</span>
                <input
                  autoComplete="address-line2"
                  value={addressLine2}
                  onChange={(event) => setAddressLine2(event.target.value)}
                  maxLength={250}
                  disabled={submitting}
                />
              </label>
              <label className="form-field">
                <span>City / Area</span>
                <input
                  autoComplete="address-level2"
                  value={city}
                  onChange={(event) => setCity(event.target.value)}
                  minLength={1}
                  maxLength={100}
                  placeholder="e.g. Bodija, Ibadan or Lekki"
                  required
                  disabled={submitting}
                />
              </label>
              <label className="form-field">
                <span>State</span>
                <select
                  value={stateRegion}
                  onChange={(event) => setStateRegion(event.target.value)}
                  required
                  disabled={submitting}
                >
                  {NIGERIA_STATES.map((stateName) => (
                    <option key={stateName} value={stateName}>
                      {stateName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>Postal code (optional)</span>
                <input
                  autoComplete="postal-code"
                  value={postalCode}
                  onChange={(event) => setPostalCode(event.target.value)}
                  maxLength={20}
                  disabled={submitting}
                />
              </label>
              <label className="form-field">
                <span>Country</span>
                <input value="Nigeria (NG)" readOnly />
              </label>
              <label className="form-field address-wide">
                <span>Delivery instructions (optional)</span>
                <input
                  value={deliveryNote}
                  onChange={(event) => setDeliveryNote(event.target.value)}
                  maxLength={500}
                  placeholder="Gate code or preferred call time"
                  disabled={submitting}
                />
              </label>
              {selectedAddressId === "new" && (
                <label className="remember-option address-wide">
                  <input
                    type="checkbox"
                    checked={saveAddress}
                    onChange={(event) => setSaveAddress(event.target.checked)}
                    disabled={submitting}
                  />{" "}
                  Save this address to my account for next time
                </label>
              )}
            </div>

            {/* Pre-order acknowledgement: mandatory per pre-order item, gated
                server-side before any payable order exists. */}
            {preOrderLines.length > 0 && (
              <div className="checkout-preorder-ack-section">
                <h3>Pre-Order acknowledgement</h3>
                {preOrderLines.map((line) => {
                  const key = preOrderAckKey(line);
                  const ackText = preOrderAckTextForProduct(line.product);
                  const available = productCanPreorder(line.product);
                  return (
                    <label key={key} className="preorder-ack-card">
                      <input
                        type="checkbox"
                        checked={preOrderAcks[key] === true}
                        onChange={(event) =>
                          setPreOrderAcks((prev) => ({ ...prev, [key]: event.target.checked }))
                        }
                        disabled={submitting || !available}
                      />
                      <span>
                        <strong>
                          {line.product.name}
                          {line.variantLabel ? ` (${line.variantLabel})` : ""}
                        </strong>{" "}
                        — Pre-Order
                        <span className="preorder-ack-text">
                          {available
                            ? ackText
                            : "This Pre-Order is no longer available. Please remove it from your bag."}
                        </span>
                      </span>
                    </label>
                  );
                })}
                <p className="preorder-ack-note">
                  Each Pre-Order item needs its own confirmation before we can take payment. Estimates are not
                  guaranteed dates. <Link href="/pre-order">How Pre-Orders work</Link>
                </p>
                <p className="preorder-ack-note">{PRE_ORDER_DISCLOSURE}</p>
                <p className="preorder-ack-note">{PRE_ORDER_PAYMENT_DISCLOSURE}</p>
                <p className="preorder-ack-note">
                  When the item reaches NEXTVO in Nigeria, we will ask you to pay its local delivery fee. You will
                  get a secure payment link on your order page. The fee is not charged today.
                </p>
              </div>
            )}

            {/* Payment Option Selector: Pay Now vs Pay on Delivery */}
            <div className="checkout-payment-section">
              <h3>
                <Lock size={17} aria-hidden="true" /> 2. Choose how you want to pay
              </h3>

              <div className="payment-plan-grid">
                <label className={`payment-plan-card ${paymentPlan === "pay_now" ? "is-selected" : ""}`}>
                  <input
                    type="radio"
                    name="paymentPlan"
                    value="pay_now"
                    checked={paymentPlan === "pay_now"}
                    onChange={() => setPaymentPlan("pay_now")}
                    disabled={submitting}
                  />
                  <div className="payment-plan-body">
                    <div className="payment-plan-top">
                      <strong>Pay Full Amount Now</strong>
                      <span className="payment-plan-tag">Fastest · Nationwide</span>
                    </div>
                    <p>
                      Pay <strong>{formatPrice(breakdown.totalOrderNgn, "NGN")}</strong> safely now via ATM
                      Card, Paystack One-Time Transfer, or USSD. Nothing left to pay when rider arrives.
                    </p>
                  </div>
                </label>

                {settings.podEnabled && (
                  <label
                    className={`payment-plan-card ${paymentPlan === "pay_on_delivery" ? "is-selected" : ""} ${!podEligible ? "is-disabled" : ""}`}
                  >
                    <input
                      type="radio"
                      name="paymentPlan"
                      value="pay_on_delivery"
                      checked={paymentPlan === "pay_on_delivery"}
                      disabled={!podEligible || submitting}
                      onChange={() => setPaymentPlan("pay_on_delivery")}
                    />
                    <div className="payment-plan-body">
                      <div className="payment-plan-top">
                        <strong>
                          <QrCode size={15} aria-hidden="true" /> Pay on Delivery
                        </strong>
                        <span className="payment-plan-tag is-pod">
                          {settings.podCoverage === "ibadan_only" ? "Ibadan / Oyo" : "Available"}
                        </span>
                      </div>
                      {preOrderLines.length > 0 && (
                        <p className="preorder-ack-note">
                          Not available with Pre-Order items. Pay the product price now. The Pre-Order local
                          delivery fee is requested separately when the item reaches NEXTVO.
                        </p>
                      )}
                      {podEligible ? (
                        <>
                          <p>
                            Pay just{" "}
                            <strong>{formatPrice(currentCommitmentHint, "NGN")} commitment fee</strong> now to
                            confirm your order (this is <strong>NOT</strong> an extra charge—it is subtracted
                            from your total!). Pay the remaining{" "}
                            <strong>
                              {formatPrice(
                                Math.max(0, breakdown.totalOrderNgn - currentCommitmentHint),
                                "NGN",
                              )}
                            </strong>{" "}
                            when our rider brings your item via QR code or cash.
                          </p>
                          {preOrderLines.length > 0 && (
                            <p className="preorder-ack-note">
                              Pre-order local delivery is separate from this total. It is payable when your order
                              reaches NEXTVO.
                            </p>
                          )}
                          {settings.inspectBeforeBalanceEnabled && (
                            <span className="pod-inspect-pill">
                              <Eye size={13} aria-hidden="true" /> Check your package with our rider before
                              scanning QR to pay balance
                            </span>
                          )}
                        </>
                      ) : preOrderLines.length > 0 ? null : (
                        <p>
                          Pay on Delivery with our local rider is available in{" "}
                          <strong>Ibadan / Oyo State</strong>. For {stateRegion}, please use{" "}
                          <strong>Pay Full Amount Now</strong> (2–3 day nationwide delivery).
                        </p>
                      )}
                    </div>
                  </label>
                )}
              </div>

              {settings.preDispatchVideoEnabled && (
                <label className="checkout-video-proof">
                  <input
                    type="checkbox"
                    checked={requestTestVideo}
                    onChange={(event) => setRequestTestVideo(event.target.checked)}
                    disabled={submitting}
                  />
                  <div>
                    <strong>
                      <Video size={15} aria-hidden="true" /> Send me a &ldquo;Tested Before Dispatch&rdquo;
                      WhatsApp video (Free)
                    </strong>
                    <span>
                      {settings.ownerName}&apos;s team will send a quick video of your exact item tested and
                      packed with your name before dispatch.
                    </span>
                  </div>
                </label>
              )}
            </div>
          </div>

          <aside className="order-summary checkout-summary-card">
            <h2>Order summary</h2>

            {checkoutQuote && freeThreshold !== null && !breakdown.promoFreeDeliveryApplied && (
              <div className="free-shipping-banner" role="status">
                {checkoutQuote.isFreeShipping ? (
                  <p className="free-shipping-unlocked">
                    <CheckCircle2 size={15} /> Free delivery unlocked for {stateRegion}!
                  </p>
                ) : (
                  <p>
                    Add <strong>{formatPrice(checkoutQuote.amountUntilFreeShippingNgn, "NGN")}</strong>{" "}
                    more for free {stateRegion} delivery.
                  </p>
                )}
                <div className="free-shipping-track" aria-hidden="true">
                  <span style={{ width: `${freeProgressPercent}%` }} />
                </div>
              </div>
            )}

            <div className="checkout-line-items">
              {items.map((line) => (
                <div className="summary-line" key={`${line.product.id}:${line.variantKey}`}>
                  <span>
                    {line.product.name}
                    {line.options.length
                      ? ` (${line.options.map((option) => `${option.label}: ${option.value}`).join(", ")})`
                      : line.variantLabel
                        ? ` (${line.variantLabel})`
                        : ""}{" "}
                    × {line.quantity}
                  </span>
                  <span>{formatPrice(linePrice(line) * line.quantity, "NGN")}</span>
                </div>
              ))}
            </div>

            <div className="summary-line">
              <span>Items subtotal</span>
              <span>{formatPrice(ngnSubtotal, "NGN")}</span>
            </div>

            <div className="summary-line">
              <span>
                {preOrderLines.length > 0 && checkoutQuote ? "In-stock delivery fee" : "Delivery fee"} ({city ? `${city}, ` : ""}
                {stateRegion})
                {shippingQuote?.estimatedWindowLabel ? (
                  <small className="shipping-eta">
                    <Truck size={13} />{" "}
                    {breakdown.isIbadan
                      ? "Same-day (before 12pm) / Next-day"
                      : shippingQuote.estimatedWindowLabel}
                  </small>
                ) : null}
              </span>
              <span>
                {!shippingQuote
                  ? "Unavailable"
                  : !checkoutQuote
                    ? "Not charged now"
                  : breakdown.promoFreeDeliveryApplied
                    ? "FREE (First 20 Offer!)"
                    : breakdown.shippingFeeNgn === 0
                      ? "Free"
                      : formatPrice(breakdown.shippingFeeNgn, "NGN")}
              </span>
            </div>

            {preOrderLines.length > 0 && (
              <div className="summary-line is-preorder-delivery-line">
                <span>
                  Pre-order local delivery
                  <small className="shipping-eta">
                    Payable when your order reaches NEXTVO. Not part of this payment.
                  </small>
                </span>
                <span>{deferredPreOrderFeeNgn > 0 ? formatPrice(deferredPreOrderFeeNgn, "NGN") : "Free"}</span>
              </div>
            )}

            {breakdown.promoGiftLabel && (
              <div className="summary-line is-gift-line">
                <span>
                  <Gift size={14} aria-hidden="true" /> Bonus Gift ({promo.limit}-Order Offer)
                </span>
                <span>{breakdown.promoGiftLabel} (₦0)</span>
              </div>
            )}

            {!shippingQuote && (
              <p className="form-error" role="alert">
                Delivery to {stateRegion} is not yet configured. Please choose another state or contact NEXTVO
                on WhatsApp ({settings.whatsappNumber}).
              </p>
            )}

            <div className="summary-line checkout-grand-total">
              <strong>Total Order + Delivery</strong>
              <strong>{formatPrice(breakdown.totalOrderNgn, "NGN")}</strong>
            </div>

            {paymentPlan === "pay_on_delivery" && podEligible && (
              <div className="pod-breakdown-box">
                <div className="pod-breakdown-row is-now">
                  <span>Pay Now (Commitment Fee)</span>
                  <strong>{formatPrice(breakdown.payableNowNgn, "NGN")}</strong>
                </div>
                <div className="pod-breakdown-row">
                  <span>Balance Left on Delivery (Rider QR)</span>
                  <strong>{formatPrice(breakdown.balanceDueOnDeliveryNgn, "NGN")}</strong>
                </div>
              </div>
            )}

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button
              className="button button-dark checkout-pay-button"
              type="submit"
              disabled={submitting || !shippingQuote || !preOrderAckComplete}
            >
              {submitting ? (
                "Opening Official NEXTVO Paystack…"
              ) : paymentPlan === "pay_on_delivery" && podEligible ? (
                <>
                  Pay {formatPrice(breakdown.payableNowNgn, "NGN")} Commitment Fee <ArrowRight size={16} />
                </>
              ) : (
                <>
                  Pay {formatPrice(breakdown.payableNowNgn, "NGN")} Now <ArrowRight size={16} />
                </>
              )}
            </button>

            <div className="paystack-privacy-box">
              <strong>
                <ShieldCheck size={15} aria-hidden="true" /> Safe Paystack Checkout (NEXTVO)
              </strong>
              <p>
                Pay with ATM Card, Bank Transfer (Paystack gives a temporary one-time account showing{" "}
                <strong>NEXTVO</strong>), or USSD. Your bank & card details stay private—never exposed to
                anyone.
              </p>
            </div>
          </aside>
        </form>
      )}
    </AccountGate>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, LockKeyhole, MapPin, ShieldCheck, Truck } from "lucide-react";
import { AccountGate } from "@/components/auth/AuthForms";
import { useAuth } from "@/context/AuthContext";
import { useCart } from "@/context/CartContext";
import { linePrice } from "@/lib/cart-utils";
import { calculateShippingQuote, NIGERIA_STATES } from "@/lib/shipping";
import { formatPrice } from "@/lib/utils";
import type { CheckoutRuntimeStatus } from "@/types/shipping";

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

  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>("new");
  const [recipientName, setRecipientName] = useState("");
  const [phone, setPhone] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [city, setCity] = useState("");
  const [stateRegion, setStateRegion] = useState("Lagos");
  const [postalCode, setPostalCode] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [saveAddress, setSaveAddress] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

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
        setStateRegion(preferred.state_region || "Lagos");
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
  const shippingQuote = useMemo(
    () => calculateShippingQuote(status.shippingZones, stateRegion, ngnSubtotal, "NG"),
    [status.shippingZones, stateRegion, ngnSubtotal],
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
        <Link href="/explore" className="button button-dark">
          Browse the catalog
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
        <h2>Your bag is saved, but orders aren't being accepted yet.</h2>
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
                {line.variantLabel ? ` · ${line.variantLabel}` : ""} × {line.quantity}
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
          {currencySubtotals.length > 1 && (
            <p className="summary-currency-note">No exchange conversion is applied.</p>
          )}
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
          items: items.map((line) => ({
            productId: line.product.id,
            variantId: line.variantId,
            quantity: line.quantity,
          })),
          saveAddress: selectedAddressId === "new" && saveAddress,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        authorizationUrl?: string;
        error?: string;
      } | null;

      if (!response.ok || !payload?.authorizationUrl) {
        setError(payload?.error || "Could not start checkout. No payment was taken.");
        setSubmitting(false);
        return;
      }

      window.location.assign(payload.authorizationUrl);
    } catch {
      setError("Network error while preparing checkout. Please check your connection and try again.");
      setSubmitting(false);
    }
  }

  const orderTotalNgn = ngnSubtotal + (shippingQuote?.feeNgn ?? 0);
  const freeThreshold = shippingQuote?.freeShippingThresholdNgn ?? null;
  const freeProgressPercent =
    freeThreshold && freeThreshold > 0 ? Math.min(100, Math.round((ngnSubtotal / freeThreshold) * 100)) : 0;

  return (
    <AccountGate returnTo="/checkout">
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
            <div className="account-panel-heading">
              <h2>
                <MapPin size={18} /> Delivery details (Nigeria)
              </h2>
              <p>Select a saved address or enter where your order should be delivered.</p>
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
                <span>Phone number</span>
                <input
                  type="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  minLength={5}
                  maxLength={30}
                  placeholder="e.g. 0803 000 0000"
                  required
                  disabled={submitting}
                />
              </label>
              <label className="form-field address-wide">
                <span>Street address & landmark</span>
                <input
                  autoComplete="address-line1"
                  value={addressLine1}
                  onChange={(event) => setAddressLine1(event.target.value)}
                  minLength={5}
                  maxLength={250}
                  required
                  disabled={submitting}
                />
              </label>
              <label className="form-field address-wide">
                <span>Apartment, suite or bus-stop (optional)</span>
                <input
                  autoComplete="address-line2"
                  value={addressLine2}
                  onChange={(event) => setAddressLine2(event.target.value)}
                  maxLength={250}
                  disabled={submitting}
                />
              </label>
              <label className="form-field">
                <span>City / town</span>
                <input
                  autoComplete="address-level2"
                  value={city}
                  onChange={(event) => setCity(event.target.value)}
                  minLength={1}
                  maxLength={100}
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
                  placeholder="Gate code or preferred call instructions"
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
          </div>

          <aside className="order-summary checkout-summary-card">
            <h2>Order summary</h2>

            {freeThreshold !== null && (
              <div className="free-shipping-banner" role="status">
                {shippingQuote?.isFreeShipping ? (
                  <p className="free-shipping-unlocked">
                    <CheckCircle2 size={15} /> Free delivery unlocked for {stateRegion}!
                  </p>
                ) : (
                  <p>
                    Add <strong>{formatPrice(shippingQuote?.amountUntilFreeShippingNgn ?? 0, "NGN")}</strong>{" "}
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
                    {line.variantLabel ? ` (${line.variantLabel})` : ""} × {line.quantity}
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
                Delivery ({stateRegion})
                {shippingQuote?.estimatedWindowLabel ? (
                  <small className="shipping-eta">
                    <Truck size={13} /> {shippingQuote.zone.name} · {shippingQuote.estimatedWindowLabel}
                  </small>
                ) : null}
              </span>
              <span>
                {!shippingQuote
                  ? "Unavailable"
                  : shippingQuote.isFreeShipping || shippingQuote.feeNgn === 0
                    ? "Free"
                    : formatPrice(shippingQuote.feeNgn, "NGN")}
              </span>
            </div>

            {!shippingQuote && (
              <p className="form-error" role="alert">
                Delivery to {stateRegion} is not yet configured. Please choose another state or contact
                support.
              </p>
            )}

            <div className="summary-line checkout-grand-total">
              <strong>Total to pay</strong>
              <strong>{formatPrice(orderTotalNgn, "NGN")}</strong>
            </div>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button
              className="button button-dark checkout-pay-button"
              type="submit"
              disabled={submitting || !shippingQuote}
            >
              {submitting ? (
                "Redirecting to Paystack…"
              ) : (
                <>
                  Pay {formatPrice(orderTotalNgn, "NGN")} with Paystack <ArrowRight size={16} />
                </>
              )}
            </button>

            <p className="summary-note">
              <ShieldCheck size={14} /> Card, Bank Transfer, and USSD payments are processed securely by
              Paystack. Your order is marked paid only after server-side verification.
            </p>
          </aside>
        </form>
      )}
    </AccountGate>
  );
}

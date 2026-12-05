"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Clock3,
  KeyRound,
  MessageCircle,
  Printer,
  QrCode,
  RefreshCw,
} from "lucide-react";
import { AccountGate } from "@/components/auth/AuthForms";
import { useAuth } from "@/context/AuthContext";
import { useCart } from "@/context/CartContext";
import { DEFAULT_STORE_SETTINGS, formatWhatsAppHref } from "@/lib/store-settings";
import { formatPrice } from "@/lib/utils";

interface PaidReceipt {
  state: "paid";
  paymentStatus: string;
  paymentPlan: "pay_now" | "pay_on_delivery";
  orderId: string;
  trackingCode: string;
  totalAmountNgn: number;
  commitmentFeeNgn: number;
  amountPaidNgn: number;
  balanceDueNgn: number;
  balancePaymentToken: string | null;
  deliveryPin: string;
  requestTestVideo: boolean;
  promoGiftLabel: string;
  deliveryCity: string;
  deliveryState: string;
  currencyCode: string;
}

type VerificationOutcome =
  | { state: "verifying" }
  | PaidReceipt
  | {
      state: "pending";
      orderId: string;
      trackingCode: string;
    }
  | {
      state: "failed";
      message: string;
    };

export function CheckoutVerifyClient() {
  const searchParams = useSearchParams();
  const reference = (searchParams.get("reference") || searchParams.get("trxref") || "").trim();
  const returnTo = reference
    ? `/checkout/verify?reference=${encodeURIComponent(reference)}`
    : "/checkout/verify";

  return (
    <AccountGate returnTo={returnTo}>
      <VerifiedInner reference={reference} />
    </AccountGate>
  );
}

function VerifiedInner({ reference }: { reference: string }) {
  const { client } = useAuth();
  const { clearCart } = useCart();
  const clearedRef = useRef(false);
  const [whatsappNumber, setWhatsappNumber] = useState(DEFAULT_STORE_SETTINGS.whatsappNumber);
  const [outcome, setOutcome] = useState<VerificationOutcome>(() =>
    reference ? { state: "verifying" } : { state: "failed", message: "Missing payment reference in URL." },
  );

  useEffect(() => {
    fetch("/api/shipping/zones")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { storeSettings?: { whatsappNumber?: string } } | null) => {
        if (data?.storeSettings?.whatsappNumber) {
          setWhatsappNumber(data.storeSettings.whatsappNumber);
        }
      })
      .catch(() => undefined);
  }, []);

  const checkPayment = useCallback(async () => {
    if (!reference || !client) return;
    setOutcome({ state: "verifying" });

    try {
      const { data: sessionData } = await client.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        setOutcome({ state: "failed", message: "Please sign in to verify your payment." });
        return;
      }

      const response = await fetch("/api/orders/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ reference }),
      });

      const payload = (await response.json().catch(() => null)) as {
        status?: string;
        paymentStatus?: string;
        paymentPlan?: "pay_now" | "pay_on_delivery";
        orderId?: string;
        trackingCode?: string;
        totalAmountNgn?: number;
        commitmentFeeNgn?: number;
        amountPaidNgn?: number;
        balanceDueNgn?: number;
        balancePaymentToken?: string | null;
        deliveryPin?: string;
        requestTestVideo?: boolean;
        promoGiftLabel?: string;
        deliveryCity?: string;
        deliveryState?: string;
        currencyCode?: string;
        error?: string;
      } | null;

      if (!response.ok || !payload) {
        setOutcome({
          state: "failed",
          message: payload?.error || "We could not verify this payment reference.",
        });
        return;
      }

      if (payload.status === "paid" && payload.orderId && payload.trackingCode) {
        if (!clearedRef.current) {
          clearedRef.current = true;
          clearCart();
        }
        const total = Number(payload.totalAmountNgn ?? 0);
        setOutcome({
          state: "paid",
          paymentStatus: payload.paymentStatus || "paid",
          paymentPlan: payload.paymentPlan === "pay_on_delivery" ? "pay_on_delivery" : "pay_now",
          orderId: payload.orderId,
          trackingCode: payload.trackingCode,
          totalAmountNgn: total,
          commitmentFeeNgn: Number(payload.commitmentFeeNgn ?? 0),
          amountPaidNgn: Number(payload.amountPaidNgn ?? total),
          balanceDueNgn: Number(payload.balanceDueNgn ?? 0),
          balancePaymentToken: payload.balancePaymentToken ?? null,
          deliveryPin: payload.deliveryPin || "",
          requestTestVideo: Boolean(payload.requestTestVideo),
          promoGiftLabel: payload.promoGiftLabel || "",
          deliveryCity: payload.deliveryCity || "",
          deliveryState: payload.deliveryState || "",
          currencyCode: payload.currencyCode || "NGN",
        });
        return;
      }

      if (payload.status === "pending" && payload.orderId && payload.trackingCode) {
        setOutcome({
          state: "pending",
          orderId: payload.orderId,
          trackingCode: payload.trackingCode,
        });
        return;
      }

      setOutcome({
        state: "failed",
        message: "Payment was not completed or was cancelled. Your cart items are still saved.",
      });
    } catch {
      setOutcome({
        state: "failed",
        message: "Network error while checking payment status. Try refreshing in a moment.",
      });
    }
  }, [reference, client, clearCart]);

  useEffect(() => {
    void checkPayment();
  }, [checkPayment]);

  if (outcome.state === "verifying") {
    return (
      <div className="checkout-paused" role="status">
        <span className="loader-ring" aria-hidden="true" />
        <h2>Verifying your payment…</h2>
        <p>Checking transaction status directly with Paystack. Please keep this tab open.</p>
      </div>
    );
  }

  if (outcome.state === "paid") {
    const isPodWithBalance = outcome.paymentPlan === "pay_on_delivery" && outcome.balanceDueNgn > 0;
    const whatsappConfirmHref = formatWhatsAppHref(
      whatsappNumber,
      isPodWithBalance
        ? `Hello NEXTVO, I just paid my ${formatPrice(outcome.amountPaidNgn, "NGN")} commitment fee for Order ${outcome.trackingCode} (Balance on delivery: ${formatPrice(outcome.balanceDueNgn, "NGN")}).${outcome.requestTestVideo ? " Please send my pre-dispatch test video when packing!" : ""}`
        : `Hello NEXTVO, I just completed full payment (${formatPrice(outcome.totalAmountNgn, "NGN")}) for Order ${outcome.trackingCode}.${outcome.requestTestVideo ? " Please send my pre-dispatch test video when packing!" : ""}`,
    );

    return (
      <div className="digital-receipt-shell" role="status">
        <article className="digital-receipt-card">
          <div className="receipt-stamp-row">
            <span className="receipt-verified-badge">
              <BadgeCheck size={17} aria-hidden="true" />
              {isPodWithBalance ? "COMMITMENT FEE CONFIRMED" : "PAID IN FULL · VERIFIED"}
            </span>
            <button
              type="button"
              className="button button-outline button-compact"
              onClick={() => window.print()}
            >
              <Printer size={14} aria-hidden="true" /> Save / Print Receipt
            </button>
          </div>

          <h1>Thank you! Your NEXTVO order is confirmed.</h1>
          <p className="receipt-lead">
            {isPodWithBalance
              ? "Your commitment fee has been received and subtracted from your total. Your package is now being prepared in Ibadan."
              : "Your full payment has been verified via Paystack. Your package is now being prepared for dispatch."}
          </p>

          <div className="receipt-grid">
            <div>
              <span>Tracking Code</span>
              <strong>{outcome.trackingCode}</strong>
            </div>
            <div>
              <span>Paystack Ref</span>
              <strong>{reference}</strong>
            </div>
            <div>
              <span>Total Order + Delivery</span>
              <strong>{formatPrice(outcome.totalAmountNgn, outcome.currencyCode)}</strong>
            </div>
            <div>
              <span>Paid Now</span>
              <strong className="is-paid">{formatPrice(outcome.amountPaidNgn, outcome.currencyCode)}</strong>
            </div>
            {isPodWithBalance && (
              <div className="is-balance-highlight">
                <span>Balance Due on Delivery (Rider QR)</span>
                <strong>{formatPrice(outcome.balanceDueNgn, outcome.currencyCode)}</strong>
              </div>
            )}
            {outcome.deliveryPin && (
              <div className="is-pin-highlight">
                <span>
                  <KeyRound size={13} aria-hidden="true" /> 4-Digit Rider Delivery PIN
                </span>
                <strong>{outcome.deliveryPin}</strong>
              </div>
            )}
          </div>

          {outcome.promoGiftLabel && (
            <p className="receipt-bonus-note">
              <CheckCircle2 size={15} aria-hidden="true" /> Bonus included:{" "}
              <strong>{outcome.promoGiftLabel}</strong>
            </p>
          )}

          <div className="receipt-delivery-promise">
            <strong>Delivery Timeline:</strong> Ibadan orders placed before 12:00 PM arrive same-day (next-day
            if after 12:00 PM). Outside Ibadan arrives in 2–3 business days.
          </div>

          <div className="receipt-actions">
            <a
              href={whatsappConfirmHref}
              target="_blank"
              rel="noopener noreferrer"
              className="button whatsapp-solid-btn"
            >
              <MessageCircle size={16} aria-hidden="true" /> Get Instant WhatsApp Update ({whatsappNumber})
            </a>
            {isPodWithBalance && outcome.balancePaymentToken && (
              <Link href={`/pay-balance/${outcome.balancePaymentToken}`} className="button button-outline">
                <QrCode size={15} aria-hidden="true" /> View Rider Balance QR Page
              </Link>
            )}
            <Link href={`/account/orders/${outcome.orderId}`} className="button button-dark">
              View Order Details <ArrowRight size={16} />
            </Link>
          </div>
        </article>
      </div>
    );
  }

  if (outcome.state === "pending") {
    return (
      <div className="checkout-paused" role="status">
        <span className="checkout-lock">
          <Clock3 size={22} />
        </span>
        <span className="eyebrow">AWAITING CONFIRMATION</span>
        <h1>Payment still processing</h1>
        <p>
          Bank transfers and USSD payments can take a moment to confirm for order{" "}
          <strong>{outcome.trackingCode}</strong>.
        </p>
        <div className="checkout-actions">
          <button type="button" className="button button-dark" onClick={() => void checkPayment()}>
            <RefreshCw size={15} /> Check status again
          </button>
          <Link href={`/account/orders/${outcome.orderId}`} className="button button-outline">
            Open order page
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="checkout-paused" role="alert">
      <span className="checkout-lock">
        <AlertCircle size={22} />
      </span>
      <span className="eyebrow">VERIFICATION INCOMPLETE</span>
      <h1>Payment not confirmed</h1>
      <p>{outcome.message}</p>
      <div className="checkout-actions">
        {reference && (
          <button type="button" className="button button-outline" onClick={() => void checkPayment()}>
            <RefreshCw size={15} /> Retry check
          </button>
        )}
        <Link href="/checkout" className="button button-dark">
          Return to checkout
        </Link>
      </div>
    </div>
  );
}

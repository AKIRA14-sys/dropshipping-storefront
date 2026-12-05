"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowRight, CheckCircle2, Clock3, RefreshCw } from "lucide-react";
import { AccountGate } from "@/components/auth/AuthForms";
import { useAuth } from "@/context/AuthContext";
import { useCart } from "@/context/CartContext";
import { formatPrice } from "@/lib/utils";

type VerificationOutcome =
  | { state: "verifying" }
  | {
      state: "paid";
      orderId: string;
      trackingCode: string;
      totalAmountNgn: number;
      currencyCode: string;
    }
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
  const [outcome, setOutcome] = useState<VerificationOutcome>(() =>
    reference ? { state: "verifying" } : { state: "failed", message: "Missing payment reference in URL." },
  );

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
        orderId?: string;
        trackingCode?: string;
        totalAmountNgn?: number;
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
        setOutcome({
          state: "paid",
          orderId: payload.orderId,
          trackingCode: payload.trackingCode,
          totalAmountNgn: Number(payload.totalAmountNgn ?? 0),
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
    return (
      <div className="checkout-paused checkout-confirmed" role="status">
        <span className="checkout-lock">
          <CheckCircle2 size={24} />
        </span>
        <span className="eyebrow">PAYMENT VERIFIED</span>
        <h1>Order confirmed!</h1>
        <p>
          Reference <strong>{outcome.trackingCode}</strong> —{" "}
          <strong>{formatPrice(outcome.totalAmountNgn, outcome.currencyCode)}</strong> paid and verified.
        </p>
        <div className="checkout-actions">
          <Link href={`/account/orders/${outcome.orderId}`} className="button button-dark">
            View order details <ArrowRight size={16} />
          </Link>
          <Link href="/explore" className="button button-outline">
            Continue shopping
          </Link>
        </div>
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
        <h2>Your bank transfer is still processing.</h2>
        <p>
          Order <strong>{outcome.trackingCode}</strong> will update automatically as soon as Paystack confirms
          settlement.
        </p>
        <div className="checkout-actions">
          <button type="button" className="button button-dark" onClick={() => void checkPayment()}>
            <RefreshCw size={15} /> Check status again
          </button>
          <Link href={`/account/orders/${outcome.orderId}`} className="button button-outline">
            View in Order History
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
      <span className="eyebrow">PAYMENT NOT COMPLETED</span>
      <h2>We couldn’t confirm a completed payment.</h2>
      <p>{outcome.message}</p>
      <div className="checkout-actions">
        {reference && (
          <button type="button" className="button button-outline" onClick={() => void checkPayment()}>
            <RefreshCw size={15} /> Retry verification
          </button>
        )}
        <Link href="/checkout" className="button button-dark">
          Return to checkout <ArrowRight size={15} />
        </Link>
      </div>
    </div>
  );
}

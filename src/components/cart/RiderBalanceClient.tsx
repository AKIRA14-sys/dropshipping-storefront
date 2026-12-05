"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  BadgeCheck,
  CheckCircle2,
  Eye,
  Lock,
  MessageCircle,
  Printer,
  QrCode,
  ShieldCheck,
} from "lucide-react";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { formatPrice } from "@/lib/utils";

interface BalanceOrderPayload {
  trackingCode: string;
  customerFirstName: string;
  deliveryCity: string;
  deliveryState: string;
  status: string;
  paymentStatus: string;
  subtotalAmountNgn: number;
  shippingFeeNgn: number;
  totalAmountNgn: number;
  commitmentFeeNgn: number;
  amountPaidNgn: number;
  balanceDueNgn: number;
  riderName: string;
  items: { productName: string; variantLabel: string | null; quantity: number }[];
  balanceUrl: string;
  qrSvg: string;
  whatsappNumber: string;
}

export function RiderBalanceClient({ token }: { token: string }) {
  const searchParams = useSearchParams();
  const reference = (searchParams.get("reference") || searchParams.get("trxref") || "").trim();
  const initialRiderSlip = searchParams.get("rider") === "1";

  const [data, setData] = useState<BalanceOrderPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [paying, setPaying] = useState(false);
  const [showQrSlip, setShowQrSlip] = useState(initialRiderSlip);
  const [error, setError] = useState("");

  const loadOrder = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/orders/balance?token=${encodeURIComponent(token)}`);
      const payload = (await res.json().catch(() => null)) as
        (BalanceOrderPayload & { error?: string }) | null;
      if (!res.ok || !payload) {
        setError(payload?.error || "Could not load this NEXTVO balance link.");
      } else {
        setData(payload);
      }
    } catch {
      setError("Network error. Check your data connection and refresh.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadOrder();
  }, [loadOrder]);

  useEffect(() => {
    if (!reference) return;
    let cancelled = false;
    async function verifyReturn() {
      setVerifying(true);
      try {
        const res = await fetch("/api/orders/balance", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, reference }),
        });
        if (!cancelled && res.ok) {
          await loadOrder();
        }
      } catch {
        // user can retry
      } finally {
        if (!cancelled) setVerifying(false);
      }
    }
    void verifyReturn();
    return () => {
      cancelled = true;
    };
  }, [reference, token, loadOrder]);

  async function handlePayBalance() {
    if (!data || paying) return;
    setPaying(true);
    setError("");
    try {
      const res = await fetch("/api/orders/balance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = (await res.json().catch(() => null)) as {
        authorizationUrl?: string;
        alreadyPaid?: boolean;
        error?: string;
      } | null;

      if (payload?.alreadyPaid) {
        await loadOrder();
        setPaying(false);
        return;
      }

      if (!res.ok || !payload?.authorizationUrl) {
        setError(payload?.error || "Could not open Paystack right now. Please try again.");
        setPaying(false);
        return;
      }

      window.location.assign(payload.authorizationUrl);
    } catch {
      setError("Network error opening Paystack. Please try again.");
      setPaying(false);
    }
  }

  if (loading || verifying) {
    return (
      <div className="rider-balance-card" role="status">
        <span className="loader-ring" aria-hidden="true" />
        <h2>{verifying ? "Confirming your balance payment…" : "Loading NEXTVO order balance…"}</h2>
        <p>Connecting securely to NEXTVO & Paystack.</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rider-balance-card" role="alert">
        <AlertCircle size={26} />
        <h2>Balance link unavailable</h2>
        <p>{error || "This QR payment link could not be found."}</p>
        <Link href="/track" className="button button-dark">
          Go to Order Tracker
        </Link>
      </div>
    );
  }

  const isFullyPaid = data.paymentStatus === "paid" || data.balanceDueNgn <= 0;
  const whatsappConfirmHref = formatWhatsAppHref(
    data.whatsappNumber,
    isFullyPaid
      ? `Hello NEXTVO, I just completed my delivery balance payment for Order ${data.trackingCode}.`
      : `Hello NEXTVO, your rider is here for Order ${data.trackingCode} (${formatPrice(data.balanceDueNgn, "NGN")} balance).`,
  );

  return (
    <div className="rider-balance-wrap">
      <div className="rider-safe-banner">
        <BadgeCheck size={18} aria-hidden="true" />
        <span>
          <strong>Official NEXTVO Safe-Scan Checkout</strong> · Secured by Paystack (No personal bank
          accounts)
        </span>
      </div>

      <article className="rider-balance-card">
        <div className="rider-balance-top">
          <div>
            <span className="eyebrow">ORDER {data.trackingCode}</span>
            <h1>
              {isFullyPaid
                ? "Paid in Full — Thank You!"
                : `Hello ${data.customerFirstName}, complete your balance`}
            </h1>
            <p className="rider-balance-sub">
              Delivering to {data.deliveryCity}
              {data.deliveryState ? `, ${data.deliveryState}` : ""}
              {data.riderName ? ` · Dispatch Rider: ${data.riderName}` : ""}
            </p>
          </div>

          <button
            type="button"
            className="button button-outline button-compact"
            onClick={() => setShowQrSlip((prev) => !prev)}
          >
            <QrCode size={15} aria-hidden="true" /> {showQrSlip ? "Hide Rider QR" : "Show Rider QR"}
          </button>
        </div>

        {showQrSlip && (
          <div className="rider-qr-slip">
            <div
              className="rider-qr-svg"
              aria-label={`QR code for order ${data.trackingCode}`}
              dangerouslySetInnerHTML={{ __html: data.qrSvg }}
            />
            <div className="rider-qr-instructions">
              <strong>Rider QR Slip · Order {data.trackingCode}</strong>
              <p>
                Customer scans this QR code with their phone camera to open the official{" "}
                <strong>NEXTVO Paystack</strong> page for the exact balance (
                <strong>{formatPrice(data.balanceDueNgn, "NGN")}</strong>).
              </p>
              <button
                type="button"
                className="button button-outline button-compact"
                onClick={() => window.print()}
              >
                <Printer size={14} aria-hidden="true" /> Print QR Slip for Rider
              </button>
            </div>
          </div>
        )}

        <div className="rider-items-box">
          <h3>Package items</h3>
          <ul>
            {data.items.map((item, idx) => (
              <li key={`${item.productName}-${idx}`}>
                <span>
                  {item.productName}
                  {item.variantLabel ? ` (${item.variantLabel})` : ""} × {item.quantity}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="rider-math-box">
          <div className="rider-math-line">
            <span>Items + Delivery Total</span>
            <span>{formatPrice(data.totalAmountNgn, "NGN")}</span>
          </div>
          <div className="rider-math-line is-credit">
            <span>Commitment Fee Already Paid</span>
            <span>− {formatPrice(data.amountPaidNgn, "NGN")}</span>
          </div>
          <div className="rider-math-total">
            <span>{isFullyPaid ? "Remaining Balance" : "Exact Balance Due Now"}</span>
            <strong>{formatPrice(isFullyPaid ? 0 : data.balanceDueNgn, "NGN")}</strong>
          </div>
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        {isFullyPaid ? (
          <div className="rider-paid-success" role="status">
            <CheckCircle2 size={28} aria-hidden="true" />
            <div>
              <strong>BALANCE PAID & VERIFIED</strong>
              <p>
                Show this green confirmation screen (and your 4-digit Delivery PIN from your receipt) to your
                NEXTVO dispatch rider to collect your package.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="rider-inspect-note">
              <Eye size={17} aria-hidden="true" />
              <p>
                <strong>Check your item first:</strong> Confirm your package with our rider, then tap below to
                pay <strong>{formatPrice(data.balanceDueNgn, "NGN")}</strong> with Card, Paystack One-Time
                Bank Transfer, or USSD.
              </p>
            </div>

            <button
              type="button"
              className="button button-dark rider-pay-btn"
              disabled={paying}
              onClick={() => void handlePayBalance()}
            >
              <Lock size={16} aria-hidden="true" />{" "}
              {paying
                ? "Opening Paystack…"
                : `Pay ${formatPrice(data.balanceDueNgn, "NGN")} Balance with Paystack`}
            </button>
          </>
        )}

        <div className="rider-footer-actions">
          <a
            href={whatsappConfirmHref}
            target="_blank"
            rel="noopener noreferrer"
            className="button whatsapp-solid-btn"
          >
            <MessageCircle size={16} aria-hidden="true" /> Confirm with NEXTVO on WhatsApp
          </a>
          <Link href="/shop" className="button button-outline">
            Back to Store
          </Link>
        </div>

        <p className="rider-security-foot">
          <ShieldCheck size={14} aria-hidden="true" /> Paystack processes your payment under{" "}
          <strong>NEXTVO</strong>. If mobile network is weak, our rider can wait while you confirm on WhatsApp{" "}
          <strong>{data.whatsappNumber}</strong>.
        </p>
      </article>
    </div>
  );
}

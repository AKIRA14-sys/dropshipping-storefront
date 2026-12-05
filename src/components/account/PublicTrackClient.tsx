"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { CheckCircle2, Clock, MessageCircle, PackageCheck, QrCode, Search, Truck, Video } from "lucide-react";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { formatDate, formatPrice } from "@/lib/utils";

interface TrackedOrder {
  trackingCode: string;
  status: string;
  paymentStatus: string;
  paymentPlan: "pay_now" | "pay_on_delivery";
  totalAmountNgn: number;
  commitmentFeeNgn: number;
  amountPaidNgn: number;
  balanceDueNgn: number;
  balancePaymentToken: string | null;
  deliveryCity: string;
  deliveryState: string;
  riderName: string;
  riderPhone: string;
  promoGiftLabel: string;
  requestTestVideo: boolean;
  createdAt: string;
  items: { productName: string; variantLabel: string | null; quantity: number }[];
}

function stepIndexForStatus(status: string): number {
  switch (status) {
    case "confirmed":
      return 1;
    case "processing":
      return 2;
    case "shipped":
      return 3;
    case "delivered":
      return 4;
    default:
      return 0;
  }
}

export function PublicTrackClient({ whatsappNumber }: { whatsappNumber: string }) {
  const [trackingCode, setTrackingCode] = useState("");
  const [contact, setContact] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [order, setOrder] = useState<TrackedOrder | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/orders/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackingCode, contact }),
      });
      const payload = (await res.json().catch(() => null)) as (TrackedOrder & { error?: string }) | null;
      if (!res.ok || !payload?.trackingCode) {
        setOrder(null);
        setError(payload?.error || "Could not find that order. Check your tracking code and phone/email.");
      } else {
        setOrder(payload);
      }
    } catch {
      setError("Network error checking order status. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const currentStep = order ? stepIndexForStatus(order.status) : 0;
  const steps = [
    { label: "Order & Payment Confirmed", icon: CheckCircle2 },
    { label: "Tested & Packed in Ibadan", icon: PackageCheck },
    { label: "Out With Dispatch Rider", icon: Truck },
    { label: "Delivered", icon: CheckCircle2 },
  ];

  const whatsappHelpHref = formatWhatsAppHref(
    whatsappNumber,
    order
      ? `Hello NEXTVO, where is my order ${order.trackingCode}?`
      : "Hello NEXTVO, please help me track my order.",
  );

  return (
    <div className="track-order-shell">
      <div className="track-order-head">
        <span className="eyebrow">LIVE ORDER TIMELINE · NO LOGIN NEEDED</span>
        <h1>Track your NEXTVO order</h1>
        <p>
          Enter your <strong>Tracking Code</strong> (from your receipt, e.g. <code>NXV-...</code>) and the{" "}
          <strong>Phone Number or Email</strong> used at checkout.
        </p>
      </div>

      <form className="track-order-form" onSubmit={(e) => void handleSubmit(e)}>
        <label className="form-field">
          <span>Tracking Code</span>
          <input
            type="text"
            required
            placeholder="e.g. NXV-8F3A21C90B"
            value={trackingCode}
            onChange={(e) => setTrackingCode(e.target.value)}
          />
        </label>
        <label className="form-field">
          <span>Phone Number or Email</span>
          <input
            type="text"
            required
            placeholder="080... or email@example.com"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
          />
        </label>
        <button type="submit" className="button button-dark" disabled={loading}>
          <Search size={16} aria-hidden="true" /> {loading ? "Checking…" : "Track Order"}
        </button>
      </form>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {order && (
        <article className="tracked-order-result" aria-live="polite">
          <div className="tracked-order-top">
            <div>
              <span className="eyebrow">TRACKING {order.trackingCode}</span>
              <h2>
                Delivering to {order.deliveryCity}
                {order.deliveryState ? `, ${order.deliveryState}` : ""}
              </h2>
              <p>Placed {formatDate(order.createdAt)}</p>
            </div>
            <span className={`order-status status-${order.status}`}>
              {order.status.replaceAll("_", " ").toUpperCase()}
            </span>
          </div>

          {order.status === "cancelled" ? (
            <div className="content-callout">
              <strong>This order was cancelled.</strong> Need help? Message NEXTVO on WhatsApp below.
            </div>
          ) : (
            <ol className="track-timeline-steps" aria-label="Delivery progress">
              {steps.map((step, idx) => {
                const stepNum = idx + 1;
                const done = currentStep >= stepNum;
                const active = currentStep === stepNum;
                const Icon = step.icon;
                return (
                  <li
                    key={step.label}
                    className={`track-step ${done ? "is-done" : ""} ${active ? "is-current" : ""}`}
                  >
                    <span className="track-step-dot">{done ? <Icon size={16} /> : <Clock size={15} />}</span>
                    <strong>{step.label}</strong>
                  </li>
                );
              })}
            </ol>
          )}

          {(order.riderName || order.riderPhone) && (
            <div className="tracked-rider-box">
              <Truck size={18} aria-hidden="true" />
              <div>
                <strong>Assigned Dispatch Rider: {order.riderName || "NEXTVO Local Rider"}</strong>
                {order.riderPhone && <p>Rider Phone: {order.riderPhone}</p>}
              </div>
            </div>
          )}

          <div className="tracked-meta-grid">
            <div className="tracked-meta-card">
              <span>Payment Summary</span>
              <strong>
                {order.paymentStatus === "paid"
                  ? `Paid in Full (${formatPrice(order.totalAmountNgn, "NGN")})`
                  : order.paymentStatus === "commitment_paid"
                    ? `Commitment Paid (${formatPrice(order.amountPaidNgn, "NGN")}) · Balance on Delivery: ${formatPrice(order.balanceDueNgn, "NGN")}`
                    : `Status: ${order.paymentStatus}`}
              </strong>
              {order.balanceDueNgn > 0 && order.balancePaymentToken && (
                <Link
                  href={`/pay-balance/${order.balancePaymentToken}`}
                  className="button button-dark button-compact"
                >
                  <QrCode size={14} aria-hidden="true" /> Open Balance QR Payment
                </Link>
              )}
            </div>

            <div className="tracked-meta-card">
              <span>Items Ordered</span>
              <ul>
                {order.items.map((item, idx) => (
                  <li key={`${item.productName}-${idx}`}>
                    {item.productName}
                    {item.variantLabel ? ` (${item.variantLabel})` : ""} × {item.quantity}
                  </li>
                ))}
              </ul>
              {order.promoGiftLabel && <small>+ Bonus: {order.promoGiftLabel}</small>}
              {order.requestTestVideo && (
                <small>
                  <Video size={12} aria-hidden="true" /> Pre-dispatch WhatsApp test video requested
                </small>
              )}
            </div>
          </div>
        </article>
      )}

      <div className="track-help-footer">
        <a
          href={whatsappHelpHref}
          target="_blank"
          rel="noopener noreferrer"
          className="button whatsapp-solid-btn"
        >
          <MessageCircle size={16} aria-hidden="true" /> Ask NEXTVO on WhatsApp ({whatsappNumber})
        </a>
        <Link href="/account/orders" className="button button-outline">
          Sign in to View Full Account Orders
        </Link>
      </div>
    </div>
  );
}

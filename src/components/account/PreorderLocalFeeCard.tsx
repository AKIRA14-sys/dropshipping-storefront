"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { formatDate, formatPrice } from "@/lib/utils";

interface FeeView {
  status: "pending" | "requested" | "paid" | "cancelled";
  amountNgn: number;
  requestedAt: string | null;
  paidAt: string | null;
}

const STATUS_COPY: Record<FeeView["status"], string> = {
  pending: "Not requested yet. We will ask you to pay this when your item reaches NEXTVO in Nigeria.",
  requested: "Payment requested. Pay securely with Paystack below.",
  paid: "Paid. Thank you. Your item is still delivered as its status shows on this page.",
  cancelled: "Cancelled. No payment is needed for this fee.",
};

/**
 * Deferred Pre-Order local delivery fee. Shown only when the order has a fee
 * record. The amount and state come from the server, and the browser never
 * sends an amount.
 */
export function PreorderLocalFeeCard({ orderId }: { orderId: string }) {
  const { client } = useAuth();
  // Read the Paystack return parameters on the client. This avoids a
  // Suspense-boundary requirement for useSearchParams on this static page.
  const [returnParams, setReturnParams] = useState<{ fromPaystack: boolean; reference: string }>({
    fromPaystack: false,
    reference: "",
  });
  const [fee, setFee] = useState<FeeView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function authHeaders(): Promise<Record<string, string> | null> {
    if (!client) return null;
    const { data } = await client.auth.getSession();
    const token = data.session?.access_token;
    return token ? { "Content-Type": "application/json", Authorization: `Bearer ${token}` } : null;
  }

  async function loadFee() {
    const headers = await authHeaders();
    if (!headers) return;
    const res = await fetch(`/api/orders/preorder-fee?orderId=${encodeURIComponent(orderId)}`, { headers });
    if (res.ok) {
      const payload = (await res.json()) as { fee: FeeView | null };
      setFee(payload.fee);
    }
    setLoaded(true);
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setReturnParams({
      fromPaystack: params.get("preorderFee") === "1",
      reference: (params.get("reference") || params.get("trxref") || "").trim(),
    });
  }, []);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    async function run() {
      const { fromPaystack, reference: returnReference } = returnParams;
      if (fromPaystack && returnReference) {
        const headers = await authHeaders();
        if (headers) {
          await fetch("/api/orders/preorder-fee", {
            method: "PUT",
            headers,
            body: JSON.stringify({ orderId, reference: returnReference }),
          });
        }
      }
      if (!cancelled) await loadFee();
    }
    void run();
    return () => {
      cancelled = true;
    };
    // Runs once the return parameters are known; authHeaders reads the live session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, client, returnParams]);

  async function handlePay() {
    setBusy(true);
    setMessage("");
    try {
      const headers = await authHeaders();
      if (!headers) {
        setMessage("Your session expired. Please sign in again.");
        return;
      }
      const res = await fetch("/api/orders/preorder-fee", {
        method: "POST",
        headers,
        body: JSON.stringify({ orderId }),
      });
      const payload = (await res.json().catch(() => null)) as { authorizationUrl?: string; error?: string } | null;
      if (!res.ok || !payload?.authorizationUrl) {
        setMessage(payload?.error || "Could not open payment. Please try again.");
        return;
      }
      window.location.assign(payload.authorizationUrl);
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded || !fee) return null;

  return (
    <section className="preorder-fee-card" aria-labelledby={`preorder-fee-${orderId}`}>
      <h3 id={`preorder-fee-${orderId}`}>Pre-Order local delivery fee</h3>
      <p>
        <strong>{formatPrice(fee.amountNgn, "NGN")}</strong> · {STATUS_COPY[fee.status]}
      </p>
      {fee.status === "requested" && (
        <button type="button" className="button button-dark" onClick={handlePay} disabled={busy}>
          {busy ? "Opening Paystack…" : "Pay local delivery fee"}
        </button>
      )}
      {fee.status === "paid" && fee.paidAt && <p className="preorder-ack-note">Paid on {formatDate(fee.paidAt)}</p>}
      {fee.status === "requested" && fee.requestedAt && (
        <p className="preorder-ack-note">Requested on {formatDate(fee.requestedAt)}</p>
      )}
      {message && (
        <p className="form-error" role="alert">
          {message}
        </p>
      )}
    </section>
  );
}

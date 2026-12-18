"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, Package } from "lucide-react";
import { storeCurrency } from "@/config/store";
import { useAuth } from "@/context/AuthContext";
import { formatDate, formatPrice } from "@/lib/utils";
import { preOrderStatusMeta } from "@/lib/preorder-contract";

interface OrderSummary {
  id: string;
  tracking_code: string | null;
  status: string;
  payment_status: string;
  total_amount_ngn: number;
  currency_code?: string;
  created_at: string;
  order_items?: Array<{ fulfilment_type?: string | null; fulfilment_status?: string | null }>;
}

function humanize(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function OrderHistory() {
  const { client, user } = useAuth();
  const userId = user?.id ?? null;
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!client || !userId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function fetchOrders() {
      const primary = await client!
        .from("orders")
        .select(
          "id,tracking_code,status,payment_status,total_amount_ngn,currency_code,created_at,order_items(fulfilment_type,fulfilment_status)",
        )
        .eq("user_id", userId!)
        .order("created_at", { ascending: false });

      if (primary.error?.code === "42703") {
        const fallback = await client!
          .from("orders")
          .select("id,tracking_code,status,payment_status,total_amount_ngn,created_at")
          .eq("user_id", userId!)
          .order("created_at", { ascending: false });
        if (cancelled) return;
        if (fallback.error) {
          setError("Order history is unavailable. Confirm the latest account database migration is applied.");
        } else {
          setOrders((fallback.data ?? []) as OrderSummary[]);
        }
        setLoading(false);
        return;
      }

      if (cancelled) return;
      if (primary.error) {
        setError("Order history is unavailable. Confirm the latest account database migration is applied.");
      } else {
        setOrders((primary.data ?? []) as OrderSummary[]);
      }
      setLoading(false);
    }

    void fetchOrders();
    return () => {
      cancelled = true;
    };
  }, [client, userId]);

  if (loading) return <p role="status">Loading your orders…</p>;
  if (error) {
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  }
  if (!orders.length) {
    return (
      <div className="account-empty">
        <Package size={25} />
        <h2>No orders yet</h2>
        <p>Orders you place after checkout is enabled will appear here.</p>
        <Link className="button button-outline" href="/shop">
          Browse departments <ArrowRight size={15} />
        </Link>
      </div>
    );
  }
  return (
    <div className="order-history-list">
      {orders.map((order) => {
        const currency = (order.currency_code || storeCurrency || "NGN").toUpperCase();
        return (
          <article className="order-history-card" key={order.id}>
            <div className="order-history-main">
              <span className="order-date">{formatDate(order.created_at)}</span>
              <strong>{order.tracking_code || `Order ${order.id.slice(0, 8)}`}</strong>
              <div className="order-status-row">
                <span className={`order-status status-${order.status}`}>{humanize(order.status)}</span>
                <span className="payment-status">Payment: {humanize(order.payment_status)}</span>
                {(order.order_items ?? [])
                  .filter((item) => item.fulfilment_type === "PRE_ORDER" && item.fulfilment_status)
                  .filter(
                    (item, index, all) =>
                      all.findIndex((other) => other.fulfilment_status === item.fulfilment_status) === index,
                  )
                  .map((item) => (
                    <span key={item.fulfilment_status} className="payment-status preorder-history-chip">
                      Pre-Order · {preOrderStatusMeta(item.fulfilment_status ?? "").label}
                    </span>
                  ))}
              </div>
            </div>
            <div className="order-history-end">
              <strong>{formatPrice(Number(order.total_amount_ngn), currency)}</strong>
              <Link
                href={`/account/orders/${order.id}`}
                aria-label={`View order ${order.tracking_code || order.id}`}
                className="text-link"
              >
                View details <ArrowRight size={15} />
              </Link>
            </div>
          </article>
        );
      })}
    </div>
  );
}

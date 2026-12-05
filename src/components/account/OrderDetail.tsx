"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Package } from "lucide-react";
import { storeCurrency } from "@/config/store";
import { useAuth } from "@/context/AuthContext";
import { formatDate, formatPrice } from "@/lib/utils";

interface OrderItem {
  id: string;
  product_name: string;
  variant_label?: string | null;
  quantity: number;
  unit_price_ngn: number;
  line_total_ngn: number;
  currency_code?: string;
}

interface Order {
  id: string;
  tracking_code: string | null;
  status: string;
  payment_status: string;
  subtotal_amount_ngn?: number;
  shipping_fee_ngn?: number;
  shipping_zone_name?: string;
  delivery_address?: string;
  delivery_city?: string;
  delivery_state?: string;
  total_amount_ngn: number;
  currency_code?: string;
  created_at: string;
  order_items: OrderItem[];
}

function humanize(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function OrderDetail({ orderId }: { orderId: string }) {
  const { client, user } = useAuth();
  const userId = user?.id ?? null;
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!client || !userId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function fetchOrder() {
      const primary = await client!
        .from("orders")
        .select(
          "id,tracking_code,status,payment_status,subtotal_amount_ngn,shipping_fee_ngn,shipping_zone_name,delivery_address,delivery_city,delivery_state,total_amount_ngn,currency_code,created_at,order_items(id,product_name,variant_label,quantity,unit_price_ngn,line_total_ngn,currency_code)",
        )
        .eq("id", orderId)
        .eq("user_id", userId!)
        .maybeSingle();

      if (primary.error?.code === "42703") {
        const fallback = await client!
          .from("orders")
          .select(
            "id,tracking_code,status,payment_status,total_amount_ngn,created_at,order_items(id,product_name,quantity,unit_price_ngn,line_total_ngn)",
          )
          .eq("id", orderId)
          .eq("user_id", userId!)
          .maybeSingle();
        if (cancelled) return;
        if (fallback.error) setError("Order details could not be loaded.");
        else setOrder(fallback.data as Order | null);
        setLoading(false);
        return;
      }

      if (cancelled) return;
      if (primary.error) setError("Order details could not be loaded.");
      else setOrder(primary.data as Order | null);
      setLoading(false);
    }

    void fetchOrder();
    return () => {
      cancelled = true;
    };
  }, [client, userId, orderId]);

  if (loading) return <p role="status">Loading order…</p>;
  if (error) {
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  }
  if (!order) {
    return (
      <div className="account-empty">
        <Package size={24} />
        <h2>Order not found</h2>
        <p>This order isn't available in your account.</p>
        <Link href="/account/orders">Back to order history</Link>
      </div>
    );
  }

  const orderCurrency = (order.currency_code || storeCurrency || "NGN").toUpperCase();
  const hasShippingBreakdown =
    typeof order.subtotal_amount_ngn === "number" && typeof order.shipping_fee_ngn === "number";

  return (
    <article className="order-detail-card">
      <Link href="/account/orders" className="back-link">
        <ArrowLeft size={15} /> Order history
      </Link>
      <span className="eyebrow">ORDER DETAILS</span>
      <h2>{order.tracking_code || `Order ${order.id.slice(0, 8)}`}</h2>
      <p>Placed {formatDate(order.created_at)}</p>
      <div className="order-status-row">
        <span className={`order-status status-${order.status}`}>{humanize(order.status)}</span>
        <span className="payment-status">Payment: {humanize(order.payment_status)}</span>
      </div>
      {order.delivery_address && (
        <div className="order-delivery-summary">
          <h3>Delivery address</h3>
          <p>
            {order.delivery_address}, {order.delivery_city}
            {order.delivery_state ? `, ${order.delivery_state}` : ""}
          </p>
        </div>
      )}
      <h3>Items</h3>
      <ul className="order-line-list">
        {order.order_items.map((item) => {
          const itemCurrency = (item.currency_code || orderCurrency).toUpperCase();
          return (
            <li key={item.id}>
              <span>
                {item.product_name}
                {item.variant_label ? ` (${item.variant_label})` : ""} × {item.quantity}
                <small>{formatPrice(Number(item.unit_price_ngn), itemCurrency)} each</small>
              </span>
              <strong>{formatPrice(Number(item.line_total_ngn), itemCurrency)}</strong>
            </li>
          );
        })}
      </ul>
      {hasShippingBreakdown && (
        <div className="order-breakdown">
          <div className="order-detail-subline">
            <span>Items subtotal</span>
            <span>{formatPrice(Number(order.subtotal_amount_ngn), orderCurrency)}</span>
          </div>
          <div className="order-detail-subline">
            <span>Delivery{order.shipping_zone_name ? ` (${order.shipping_zone_name})` : ""}</span>
            <span>
              {Number(order.shipping_fee_ngn) === 0
                ? "Free"
                : formatPrice(Number(order.shipping_fee_ngn), orderCurrency)}
            </span>
          </div>
        </div>
      )}
      <div className="order-detail-total">
        <span>Order total</span>
        <strong>{formatPrice(Number(order.total_amount_ngn), orderCurrency)}</strong>
      </div>
    </article>
  );
}

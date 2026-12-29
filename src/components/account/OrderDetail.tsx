"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Gift, KeyRound, MessageCircle, Package, Printer, QrCode, Truck } from "lucide-react";
import { storeCurrency } from "@/config/store";
import { useAuth } from "@/context/AuthContext";
import { DEFAULT_STORE_SETTINGS, formatWhatsAppHref } from "@/lib/store-settings";
import { formatDate, formatPrice } from "@/lib/utils";
import { FulfilmentTimeline } from "@/components/account/FulfilmentTimeline";
import { TrackingPanel } from "@/components/account/TrackingPanel";
import { NotificationLog } from "@/components/account/NotificationLog";
import { PreorderLocalFeeCard } from "@/components/account/PreorderLocalFeeCard";
import { isPreorderSnapshotType } from "@/lib/preorder-contract";
import {
  mergeCustomerFulfilment,
  type CustomerFulfilmentRow,
} from "@/lib/order-fulfilment";

interface OrderItem {
  id: string;
  product_name: string;
  variant_label?: string | null;
  quantity: number;
  unit_price_ngn: number;
  line_total_ngn: number;
  currency_code?: string;
  fulfilment_type?: string | null;
  fulfilment_status?: string | null;
  fulfilment_history?: unknown;
  status?: string | null;
  history?: unknown;
  delivery_min_days?: number | null;
  delivery_max_days?: number | null;
  estimated_delivery_start?: string | null;
  estimated_delivery_end?: string | null;
  estimated_delivery_date?: string | null;
  actual_delivery_date?: string | null;
  preorder_message?: string | null;
  supplier_tracking_number?: string | null;
  speedaf_tracking_number?: string | null;
  speedaf_tracking_url?: string | null;
  local_tracking_number?: string | null;
  local_tracking_url?: string | null;
  tracking_updated_at?: string | null;
  last_verified_tracking_update?: string | null;
}

interface Order {
  id: string;
  tracking_code: string | null;
  status: string;
  payment_status: string;
  payment_plan?: "pay_now" | "pay_on_delivery";
  subtotal_amount_ngn?: number;
  shipping_fee_ngn?: number;
  commitment_fee_ngn?: number;
  amount_paid_ngn?: number;
  balance_due_ngn?: number;
  balance_payment_token?: string | null;
  delivery_pin?: string;
  promo_gift_label?: string;
  rider_name?: string;
  rider_phone?: string;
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
  const [whatsappNumber, setWhatsappNumber] = useState(DEFAULT_STORE_SETTINGS.whatsappNumber);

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

  useEffect(() => {
    if (!client || !userId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function fetchOrder() {
      const readFulfilment = async (): Promise<CustomerFulfilmentRow[]> => {
        try {
          const { data, error } = await client!.rpc("get_storefront_order_fulfilment", {
            p_order_ids: [orderId],
          });
          return error ? [] : ((data ?? []) as CustomerFulfilmentRow[]);
        } catch {
          // Older databases do not have the safe RPC; basic order details remain
          // available and no fulfilment state is fabricated.
          return [];
        }
      };
      // Explicit columns only: customer-facing fields exclusively. Internal
      // admin notes and follow-up flags are never selected into a customer page.
      const primary = await client!
        .from("orders")
        .select(
          "id,tracking_code,status,payment_status,payment_plan,subtotal_amount_ngn,shipping_fee_ngn,commitment_fee_ngn,amount_paid_ngn,balance_due_ngn,balance_payment_token,delivery_pin,promo_gift_label,rider_name,rider_phone,shipping_zone_name,delivery_address,delivery_city,delivery_state,total_amount_ngn,currency_code,created_at," +
            "order_items(id,product_name,variant_label,quantity,unit_price_ngn,line_total_ngn,currency_code)",
        )
        .eq("id", orderId)
        .eq("user_id", userId!)
        .maybeSingle();

      if (primary.error?.code === "42703" || primary.error?.code === "PGRST204") {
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
        else {
          const data = fallback.data as Order | null;
          const fulfilment = await readFulfilment();
          if (cancelled) return;
          setOrder(
            data
              ? { ...data, order_items: mergeCustomerFulfilment(data.order_items ?? [], fulfilment) }
              : null,
          );
        }
        setLoading(false);
        return;
      }

      if (cancelled) return;
      if (primary.error) {
        setError("Order details could not be loaded.");
      } else {
        const data = primary.data as Order | null;
        const fulfilment = await readFulfilment();
        if (cancelled) return;
        setOrder(
          data
            ? { ...data, order_items: mergeCustomerFulfilment(data.order_items ?? [], fulfilment) }
            : null,
        );
      }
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
        <p>This order isn&apos;t available in your account.</p>
        <Link href="/account/orders">Back to order history</Link>
      </div>
    );
  }

  const orderCurrency = (order.currency_code || storeCurrency || "NGN").toUpperCase();
  const hasShippingBreakdown =
    typeof order.subtotal_amount_ngn === "number" && typeof order.shipping_fee_ngn === "number";
  const balanceDue = Number(order.balance_due_ngn ?? 0);
  const amountPaid = Number(order.amount_paid_ngn ?? 0);
  const whatsappHref = formatWhatsAppHref(
    whatsappNumber,
    `Hello NEXTVO, I need an update on my order ${order.tracking_code || order.id.slice(0, 8)}.`,
  );

  return (
    <article className="order-detail-card">
      <div className="order-detail-top-actions">
        <Link href="/account/orders" className="back-link">
          <ArrowLeft size={15} /> Order history
        </Link>
        <button type="button" className="button button-outline button-compact" onClick={() => window.print()}>
          <Printer size={14} aria-hidden="true" /> Print Receipt
        </button>
      </div>

      <span className="eyebrow">OFFICIAL NEXTVO ORDER RECEIPT</span>
      <h2>{order.tracking_code || `Order ${order.id.slice(0, 8)}`}</h2>
      <p>Placed {formatDate(order.created_at)}</p>

      <div className="order-status-row">
        <span className={`order-status status-${order.status}`}>{humanize(order.status)}</span>
        <span className="payment-status">Payment: {humanize(order.payment_status)}</span>
        {order.payment_plan === "pay_on_delivery" && <span className="payment-status">Pay on Delivery</span>}
      </div>

      {order.delivery_pin && (
        <div className="order-pin-banner">
          <KeyRound size={17} aria-hidden="true" />
          <div>
            <strong>Rider Verification PIN: {order.delivery_pin}</strong>
            <p>Share this 4-digit PIN with your NEXTVO dispatch rider when collecting your package.</p>
          </div>
        </div>
      )}

      {(order.rider_name || order.rider_phone) && (
        <div className="tracked-rider-box">
          <Truck size={18} aria-hidden="true" />
          <div>
            <strong>Dispatch Rider: {order.rider_name || "NEXTVO Local Rider"}</strong>
            {order.rider_phone && <p>Rider Phone: {order.rider_phone}</p>}
          </div>
        </div>
      )}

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
                {isPreorderSnapshotType(item.fulfilment_type) && (
                  <small className="order-item-fulfilment">Pre-Order · Ships from overseas</small>
                )}
              </span>
              <strong>{formatPrice(Number(item.line_total_ngn), itemCurrency)}</strong>
              {isPreorderSnapshotType(item.fulfilment_type) && (
                <div className="order-item-preorder-panels">
                  <FulfilmentTimeline item={item} />
                  <TrackingPanel item={item as unknown as Record<string, unknown>} />
                </div>
              )}
            </li>
          );
        })}
        {order.promo_gift_label && (
          <li>
            <span>
              <Gift size={14} aria-hidden="true" /> {order.promo_gift_label}
            </span>
            <strong>FREE</strong>
          </li>
        )}
      </ul>

      {hasShippingBreakdown && (
        <div className="order-totals-breakdown">
          <div>
            <span>Items subtotal</span>
            <span>{formatPrice(Number(order.subtotal_amount_ngn), orderCurrency)}</span>
          </div>
          <div>
            <span>Delivery{order.shipping_zone_name ? ` (${order.shipping_zone_name})` : ""}</span>
            <span>
              {Number(order.shipping_fee_ngn) === 0
                ? "Free"
                : formatPrice(Number(order.shipping_fee_ngn), orderCurrency)}
            </span>
          </div>
        </div>
      )}

      <div className="order-total-row">
        <span>Total Order + Delivery</span>
        <strong>{formatPrice(Number(order.total_amount_ngn), orderCurrency)}</strong>
      </div>

      {order.payment_plan === "pay_on_delivery" && (
        <div className="pod-breakdown-box">
          <div className="pod-breakdown-row is-now">
            <span>Paid Upfront</span>
            <strong>{formatPrice(amountPaid, orderCurrency)}</strong>
          </div>
          <div className="pod-breakdown-row">
            <span>Remaining Balance on Delivery</span>
            <strong>{formatPrice(balanceDue, orderCurrency)}</strong>
          </div>
        </div>
      )}

      <PreorderLocalFeeCard orderId={order.id} />

      <NotificationLog orderId={order.id} />

      <div className="order-detail-cta-row">
        {balanceDue > 0 && order.balance_payment_token && (
          <Link href={`/pay-balance/${order.balance_payment_token}`} className="button button-dark">
            <QrCode size={16} aria-hidden="true" /> Open / Print Rider QR Balance Page
          </Link>
        )}
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="button whatsapp-solid-btn"
        >
          <MessageCircle size={16} aria-hidden="true" /> Ask NEXTVO on WhatsApp ({whatsappNumber})
        </a>
      </div>
    </article>
  );
}

import type { CartLine } from "@/types/cart";
import { productCanPreorder, productIsPreorder } from "@/lib/catalog-helpers";
import { PRE_ORDER_DISCLOSURE, PRE_ORDER_PAYMENT_DISCLOSURE } from "@/lib/preorder-contract";

/**
 * Cart fulfilment disclosure. Every pre-order line keeps its own configured
 * estimate and paused state; mixed carts also explain independent dispatch.
 */
export function FulfilmentNotice({ lines }: { lines: CartLine[] }) {
  const preOrderLines = lines.filter((line) => productIsPreorder(line.product));
  const hasInStock = lines.some((line) => !productIsPreorder(line.product));
  // Single-type carts already show their line-level details in CartItem. Keep
  // this notice focused on mixed carts, where independent dispatch matters.
  if (preOrderLines.length === 0 || !hasInStock) return null;

  return (
    <div className="cart-fulfilment-notice" role="note">
      {hasInStock && (
        <p>
          Your items may arrive separately. In-stock items ship independently while Pre-Order items are ordered
          from our overseas supplier after payment.
        </p>
      )}
      <ul>
        {preOrderLines.map((line) => {
          const info = line.product.fulfilment;
          const available = productCanPreorder(line.product);
          return (
            <li key={`${line.product.id}:${line.variantId ?? "default"}`}>
              <strong>{line.product.name}</strong>
              {line.variantLabel ? ` (${line.variantLabel})` : ""} — Pre-Order
              {available ? "" : " · Paused"} · Ships from overseas
              {info?.minDeliveryDays != null && info.maxDeliveryDays != null && (
                <>
                  {" "}
                  · Estimated delivery: {info.minDeliveryDays}–{info.maxDeliveryDays} days (estimate, not a
                  guaranteed date)
                </>
              )}
            </li>
          );
        })}
      </ul>
      <p>{PRE_ORDER_DISCLOSURE}</p>
      <p>{PRE_ORDER_PAYMENT_DISCLOSURE}</p>
    </div>
  );
}

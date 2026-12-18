import type { CartLine } from "@/types/cart";

/**
 * Mixed-cart fulfilment notice (Part 2.3): shown only when a bag mixes in-stock
 * and pre-order items, so shoppers know items may arrive separately and that
 * in-stock items ship independently.
 */
export function FulfilmentNotice({ lines }: { lines: CartLine[] }) {
  const hasPreOrder = lines.some(
    (line) => line.product.fulfilment?.type === "PRE_ORDER" && !line.product.preOrderBlocked,
  );
  const hasInStock = lines.some((line) => line.product.fulfilment?.type !== "PRE_ORDER");
  if (!hasPreOrder || !hasInStock) return null;
  return (
    <p className="cart-fulfilment-notice" role="note">
      Your items may arrive separately. In-stock items ship independently while Pre-Order items are ordered
      from our overseas supplier after payment.
    </p>
  );
}

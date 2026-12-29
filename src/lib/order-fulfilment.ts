/** Customer-safe fulfilment row returned by get_storefront_order_fulfilment. */
export interface CustomerFulfilmentRow {
  order_id: string;
  order_item_id: string;
  product_name?: string | null;
  variant_label?: string | null;
  fulfilment_type?: string | null;
  status?: string | null;
  delivery_min_days?: number | null;
  delivery_max_days?: number | null;
  preorder_message?: string | null;
  estimated_delivery_date?: string | null;
  actual_delivery_date?: string | null;
  supplier_tracking_number?: string | null;
  speedaf_tracking_number?: string | null;
  speedaf_tracking_url?: string | null;
  last_verified_tracking_update?: string | null;
  history?: unknown;
}

/**
 * Merge safe snapshots into existing order_items without selecting private Admin
 * tables or relying on duplicate order_items fulfilment columns.
 */
export function mergeCustomerFulfilment<T extends { id: string }>(
  items: T[],
  rows: CustomerFulfilmentRow[] | null | undefined,
): T[] {
  if (!rows?.length) return items;
  const byItemId = new Map(rows.map((row) => [row.order_item_id, row]));
  return items.map((item) => {
    const snapshot = byItemId.get(item.id);
    if (!snapshot) return item;
    return { ...item, ...snapshot, id: item.id };
  });
}

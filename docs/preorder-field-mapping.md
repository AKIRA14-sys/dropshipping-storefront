# Pre-order Admin ↔ Storefront field-mapping report

**Date:** 2026-12-12
**Storefront branch:** `arena/86111e79-dropshipping-storefront`
**Admin source inspected:** `AKIRA14-sys/nextvo-admin`, `main` at `dca8d79` (read-only clone)
**Database access:** none. This is a repository/schema review, not a live Supabase inspection. No SQL has been executed.

## 1. Decision summary

The Admin repository owns the product pre-order fields, per-order-item fulfilment snapshot, append-only event log, and verified-payment confirmation trigger. The Storefront uses those names and structures; it does not create a parallel snapshot model.

There is **no verified global pre-order purchase switch** in the inspected Admin code:

- `nextvo_store_settings` contains the Admin `preorder` JSON row for threshold/workflow settings such as `sales_threshold`, not a global purchase switch.
- The Control Center `store_settings` allowlist contains no pre-order enablement field.
- Admin's actual purchase control is per product: `products.fulfilment_type` plus `products.preorder_enabled`.

Accordingly, the integration uses the product-level switch. It does not invent a global column or disable valid product-level pre-orders through a client snapshot.

## 2. Exact source-of-truth mapping

| Concept | Admin/database source of truth | Storefront normalized value / use |
| --- | --- | --- |
| Fulfilment mode | `public.products.fulfilment_type` | `PreorderInfo.fulfilmentType`; only exact lowercase `in_stock` or `pre_order` is active configuration |
| Product pause/accepting switch | `public.products.preorder_enabled` | `PreorderInfo.preorderEnabled`; required `true` for a purchasable pre-order |
| Minimum estimate | `public.products.preorder_delivery_min_days` | `PreorderInfo.minDeliveryDays`; read from the fresh product row, never a client override |
| Maximum estimate | `public.products.preorder_delivery_max_days` | `PreorderInfo.maxDeliveryDays`; must be a valid ordered range |
| Public message | `public.products.preorder_message` | `PreorderInfo.preorderMessage`; only the public Admin message |
| Private product economics | `nextvo_admin_product_details.preorder_supplier_cost_ngn`, `preorder_supplier_shipping_cost_ngn`, generated total | Never selected or returned by Storefront customer code |
| Admin purchase configuration writer | `nextvo_admin_save_product_preorder(uuid, jsonb)` and the Admin product-save transaction | Existing Admin path; preserve omitted-field behavior and protected costs |
| Purchase-time fulfilment snapshot | `public.nextvo_order_item_fulfilment` | Existing Admin snapshot; do not add a parallel snapshot to `public.order_items` |
| Snapshot type/estimates/message | `nextvo_order_item_fulfilment.fulfilment_type`, `preorder_delivery_min_days`, `preorder_delivery_max_days`, `preorder_message` | Customer-safe read model only; later product edits do not rewrite them |
| Snapshot payment/status | `nextvo_order_item_fulfilment.status` | Map Admin status codes to customer display labels; `NULL` means captured, payment not verified |
| Tracking | `supplier_tracking_number`, `speedaf_tracking_number/_url`, `estimated_delivery_date`, `actual_delivery_date`, `last_verified_tracking_update` | Explicit customer-safe fields; Speedaf is the local/Nigerian tracking record. Supplier URL is not exposed by the safe RPC |
| Fulfilment history | `public.nextvo_order_fulfilment_events` | Aggregate real events for the customer's own order; never fabricate transitions or expose raw event details |
| Acknowledgement | Existing fulfilment event log (`event_type`, `order_item_id`, `actor_kind`, `detail`, `created_at`) | Record the server-built canonical acknowledgement at order creation; no duplicate acknowledgement columns are needed |
| Verified payment evidence | `public.nextvo_verified_payments` | Existing Admin trigger advances pre-order snapshots only from verified ledger evidence; preserve this safeguard |

### Obsolete names not used as new schema

The old Storefront names `pre_order_enabled`, `pre_order_estimate_min_days`, `pre_order_estimate_max_days`, and `pre_order_message` are not Admin schema names. They must not be added as duplicate columns. The normalized Storefront property names (`fulfilmentType`, `preorderEnabled`, `minDeliveryDays`, `maxDeliveryDays`, `preorderMessage`) are application-only names mapped in `src/lib/preorder-contract.ts`.

Admin estimates are non-negative calendar-day ranges with `max >= min`; zero is valid. They are estimates, not guaranteed dates. Overseas shipping is included in the displayed product price, while the applicable local delivery fee remains separate.

## 3. Status and tracking mapping

Admin statuses remain the stored Admin vocabulary. The Storefront display contract accepts existing Storefront aliases for backwards compatibility, but new writes use Admin's codes.

| Admin stored code | Customer display key / meaning |
| --- | --- |
| `NULL` | Captured; awaiting verified payment |
| `preorder_confirmed` | `pre_order_confirmed` — payment confirmed |
| `waiting_to_order` | `waiting_for_supplier` — waiting to order from supplier |
| `ordered_from_supplier` | `ordered_from_supplier` |
| `awaiting_supplier_dispatch` | `awaiting_supplier_dispatch` |
| `in_transit_from_china` | `in_transit` — in transit from China |
| `arrived_in_nigeria` | `arrived_nigeria` |
| `with_speedaf` | `with_speedaf` |
| `out_for_delivery` | `out_for_delivery` |
| `delivered` | `delivered` |
| `delayed` | `delayed` |
| `cancelled`, `refunded` | Cancelled/refunded exception display; raw event history remains distinct |

The safe customer projection includes supplier tracking **numbers**, Nigerian Speedaf tracking number/URL, dates, and selected event fields. It excludes supplier tracking URLs, supplier costs/profit, raw event details, actor data, admin notes, and private settings.

## 4. Checkout and security contract

1. The customer must be authenticated and the order must belong to that customer.
2. The server reloads product, category, variant, price, currency, publication, and fulfilment configuration from Supabase. Browser cart snapshots are not proof of current database state. Checkout and payment gates take a fresh schema probe so a process-lifetime legacy result cannot hide a newly deployed Admin contract.
3. A purchasable pre-order requires exact `fulfilment_type = "pre_order"`, `preorder_enabled = true`, and a valid configured estimate. Paused pre-orders remain identifiable but cannot be added or checked out. In-stock rows never become pre-orders from leftover estimates or messages. Missing/malformed configuration fails closed.
4. Every pre-order line needs its own acknowledgement. The server rebuilds canonical text from fresh database estimates and persists that server-built value; client-supplied estimates, messages, fulfilment types, statuses, and snapshots are not authoritative.
5. Only valid pre-order lines bypass physical stock. Variant requirements, active/published checks, the 20-unit line cap, NGN/payment rules, and existing Paystack/POD behavior remain in force.
6. Order creation uses the existing checkout flow and Admin capture trigger. The transaction locks submitted product rows before validation/capture so Admin cannot change the configuration mid-checkout. In-stock items do not receive pre-order fulfilment rows. Pre-order rows capture order-time estimates/message and Admin economics without exposing those economics to customers.
7. Migration 017's finalizer skips physical stock reservation for lines identified by the purchase-time pre-order snapshot; it does not use the product's later current type.
8. Verified Paystack evidence goes through the service-role ledger RPC. Initial Pay Now payments and final POD balance payments can confirm snapshots; an initial partial POD commitment cannot. Migration 017 also guards Admin's confirmation trigger against partial/foreign ledger evidence and re-fires it safely on retry. Paid retries re-verify with Paystack; webhook ledger failures return 500 and unknown schema state returns 503 rather than being acknowledged.
9. Customer order reads use an explicitly scoped, customer-owned safe RPC. Opening `nextvo_order_item_fulfilment` directly to all authenticated users would expose supplier costs and estimated profit and is therefore not acceptable.

## 5. SQL reconciliation status

The original provisional migration `014` remains unchanged in Git and is obsolete; its live state is unknown. The repair adds a separate reconciled, review-only `017_preorder_storefront_admin_adapter.sql`. Neither file **must be executed blindly**, and 014 must not be applied as part of this repair. Before an owner applies 017, the owner must:

- verify the Admin foundation/capture objects, live function signatures, existing data, constraints, and RLS;
- retain the Admin product columns, capture table/trigger, event log, and verified-payment trigger rather than adding duplicate structures;
- review the six-argument checkout function and five-argument compatibility wrapper, including the existing proposed `p_pre_order` argument used by the Storefront route;
- validate acknowledgements and fulfilment configuration inside the database transaction, with product row locks, and verify that every pre-order snapshot was captured;
- review the pre-order-aware finalizer, guarded Admin confirmation trigger, ledger locking/idempotency, full-settlement rules, and service-role/authenticated grants;
- provide/test the customer-owned safe snapshot read without private costs, raw details, or supplier URLs;
- test Pay Now, mixed carts, POD commitment/final balance, repeated webhooks, and paid retries on staging.

Migration 017 is atomic in the draft. It has passed static SQL parsing, and an isolated temporary PGlite harness executed the extracted finalizer, ledger, and confirmation-trigger bodies against minimal tables with 10 passing runtime cases. The full migration has not been executed against PostgreSQL or Supabase, deployed, or verified in a real browser. No live schema compatibility, RLS behavior, full-migration execution, or browser verification is claimed.

## 6. Files inspected for this report

### Storefront

- `src/lib/preorder-contract.ts`, `src/lib/preorder-support.ts`, `src/lib/preorder-payment.ts`, `src/lib/order-fulfilment.ts`
- `src/lib/product-mapper.ts`, `src/lib/products.ts`, `src/lib/catalog-helpers.ts`, `src/lib/cart-utils.ts`, `src/lib/order-variant-validation.ts`
- `src/types/product.ts`, cart/context and catalogue browser files
- `src/components/products/ProductCard.tsx`, `ProductPurchasePanel.tsx`, `AddToCartButton.tsx`
- `src/components/cart/CartItem.tsx`, `FulfilmentNotice.tsx`, `CheckoutForm.tsx`
- `src/app/api/orders/create/route.ts`, `verify/route.ts`, `balance/route.ts`, and `src/app/api/webhooks/paystack/route.ts`
- `src/components/account/OrderDetail.tsx`, `OrderHistory.tsx`, `FulfilmentTimeline.tsx`, `TrackingPanel.tsx`
- Storefront migrations `001`–`017`, with detailed comparison of checkout, account, Paystack/POD, the unchanged obsolete `014`, and the new `017` adapter
- Existing pre-order, cart, checkout, order, product, API, and component tests under `tests/`

### Admin (read-only)

- Admin product/save, pre-order API, settings, capture, payment, fulfilment, and notification implementations
- `supabase/admin-setup.sql`
- `supabase/migrations/20261217100000_nextvo_preorder_foundation.sql`
- `supabase/migrations/20261217110000_nextvo_preorder_capture.sql`
- `supabase/migrations/20261217120000_nextvo_preorder_fulfilment_admin.sql`
- `supabase/migrations/20261217130000_nextvo_preorder_notifications.sql`
- Admin pre-order, product-save, variant-permission, settings, and SQL regression tests

## 7. Acceptance coverage

The implementation covers active custom-estimate mapping; paused identification/blocking; in-stock leftover-field isolation; malformed-config fail-closed behavior; publication/category visibility; catalogue/search/homepage mapping; PDP badges/messages/disclosures; purchase-button and variant rules; fresh cart verification and mixed-cart disclosure; per-line acknowledgement; authenticated authoritative checkout; client-override rejection; mixed-cart payment preservation; Admin-only snapshot capture; verified-payment confirmation/history; safe customer order snapshots/tracking; and SQL/RLS/idempotency review guidance.

Repository tests and static checks are verification aids, not substitutes for the staging SQL/RLS and real-browser checks listed above.

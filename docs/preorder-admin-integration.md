# NEXTVO Pre-Order Integration — Storefront Audit & Admin Contract (Part 1)

Date: 2026-12-12 · Branch: `arena/86111e79-dropshipping-storefront` (from `main@39fefc4` =
merged PR #22) · Scope: storefront-side integration with the NEXTVO Admin Pre-Order system
(shared Supabase project). The Admin repository is **read-only** for this work.

---

## 1. Existing storefront architecture (audited — preserved, not rebuilt)

| Layer              | Implementation                                                                                                                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework          | Next.js 16.4.6 App Router, React 19, TypeScript 5.8, hand-authored CSS (`docs/design-system.md` tokens; no Tailwind/animation libs)                                                                                                                                          |
| Product listing    | `/shop`, `/categories/[slug]`, `/explore`, `/new-arrivals`, `/offers` via `src/lib/products.ts` (embed-fallback ladder, 5,000-item cap, error≠empty)                                                                                                                         |
| Product detail     | `src/app/products/[slug]/page.tsx` + `ProductGallery`/`ProductPurchasePanel`/`VariantSelector`; tri-state lookup (ready/not-found/unavailable)                                                                                                                               |
| Categories         | `src/lib/categories.ts` + `src/data/categories.ts`; `categories!inner` filters keep unpublished children hidden                                                                                                                                                              |
| Supabase           | `src/lib/supabase/{client,server}.ts` — anon/public client for catalog, server-only admin client; URL guard (https or localhost)                                                                                                                                             |
| Cart               | `CartContext` — guest localStorage + device token, per-user mirror merge, variant-aware lines, server revalidation via `POST /api/catalog/verify`                                                                                                                            |
| Checkout           | `CheckoutForm` → `POST /api/orders/create` → **`create_checkout_order(p_user_id, p_customer_email, p_delivery, p_items)`** (security-definer RPC: authoritative prices, stock, variants, shipping) → Paystack init → `orders/verify` + signed webhooks (fail-closed preview) |
| Orders/history     | `track_public_order(tracking_code, email)` RPC (public), account pages (`/account/orders/[id]`) via service-role reads                                                                                                                                                       |
| Auth               | Supabase email/password (`AuthContext`), account isolation enforced server-side                                                                                                                                                                                              |
| Mobile             | Mobile bottom nav + safe-area, drawer layout, 320–412px verified in QA                                                                                                                                                                                                       |
| Variants/inventory | `product_variants` (JSONB options) + `product_variant_options` (012); required-selection gating; `variantsUnverified` purchase safety (PR #22)                                                                                                                               |
| Notifications      | Display surfaces (toast, order pages); Admin owns outbound automation                                                                                                                                                                                                        |

## 2. Admin repository inspection (read-only) — REAL contracts found

Inspected `AKIRA14-sys/nextvo-admin` main (`5210530`, PR #34) **and all 17 remote branches**:

### 2.1 Shared schema that exists today (verified names, with provenance)

- **`public.orders`** — `id, tracking_code ('AK-…'), customer_*, delivery_*, status CHECK IN
('awaiting_payment','confirmed','processing','shipped','delivered','cancelled'),
total_amount_ngn, payment_status/payment_plan/payment_provider/payment_reference,
paystack_access_code, paid_at, amount_paid_ngn, balance_due_ngn, rider_name, rider_phone,
delivery_pin, admin_note, follow_up_at, updated_at`
  (storefront `supabase/migrations/004_orders_and_public_rpc.sql`, `008`, `009`;
  admin `supabase/admin-setup.sql` (admin_note/follow_up_at),
  `20261205100000_nextvo_control_center_settings_orders.sql`).
- **`public.order_items`** — `id, order_id, product_id (set null on delete), product_name,
unit_price_ngn, quantity (1–20), line_total_ngn, variant_id, variant_label, sku`
  (004 + 009). Price/variant snapshots already preserved per line.
- **Order creation RPC** — `create_checkout_order(p_user_id, p_customer_email, p_delivery jsonb,
p_items jsonb)` — re-prices from catalog, validates stock/variants/shipping server-side
  (009). This is the only order-creation path; the storefront never inserts orders directly.
- **Public tracking RPC** — `track_public_order(p_tracking_code, p_email)` returns a
  hand-built jsonb (never raw rows) — safe by construction (004).
- **Dispatch RPC (Admin)** — `nextvo_admin_dispatch_order(p_order_id, rider_name, rider_phone,
p_status, p_delivery_pin)` — validates the 6-status enum, pins scope so Admin cannot edit
  prices from the dispatch form. The storefront `/track` page reads `rider_name, rider_phone,
status, delivery_pin`.
- **Private supplier boundary** — `public.nextvo_admin_product_details`
  (`local_sourcing_cost_ngn`, `source_data` jsonb with internal supplier cost/URL) +
  `nextvo_inventory_history`, `nextvo_import_history`, `nextvo_verified_payments`,
  `nextvo_product_audit`, `nextvo_payment_events`. **Never queried by the storefront;
  supplier costs/profit/URLs must never appear in any customer API or page.**
- **Notification infra (Admin-owned)** — `nextvo_notification_log`
  (`channel default 'whatsapp', order_id, template, recipient_masked, status IN
('sent','failed','skipped'), error_summary, created_at`) + `nextvo_notification_rules`.
  Outbound automation stays Admin-side; the storefront only _displays_ log entries.
- **Store settings** — storefront `store_settings` (id='default') is the live shared
  settings row (delivery fees, POD, returns, promos). Admin writes via its control center.

### 2.2 Pre-order layer — MISSING (as of 2026-12-12)

No pre-order code, migration, table or column exists on any Admin branch (`grep` across
`src/`, `supabase/`; `git ls-remote` shows no pre-order branches). The following pieces
of the target system are **not yet implemented by the Admin session**:

1. Product fulfilment type (`IN_STOCK` / `PRE_ORDER`) on published products.
2. Pre-order enable/disable control (global) and per-product switch.
3. Per-product delivery estimates (min/max days) and public pre-order message.
4. Order-item fulfilment snapshots (ack text, ack timestamp, estimate, message, price snapshot).
5. Pre-order fulfilment statuses (the 11-state vocabulary) + per-item history.
6. Estimated delivery date range persistence.
7. Supplier tracking number/URL vs Nigerian last-mile tracking (Speedaf) fields.

## 3. Integration adapter (the documented seam)

Because the Admin pre-order implementation is not committed, the storefront ships a
**fail-closed adapter** instead of an invented parallel system:

- **`src/lib/preorder-contract.ts`** — the ONLY module that knows pre-order field names.
  It defines: the fulfilment type enum, the 11-status vocabulary with display labels,
  the delivery-date-range calculator, the dynamic acknowledgement text builder, defensive
  row readers (absent fields ⇒ today's in-stock behaviour), and a cached schema probe
  (`detectPreOrderSupport`) that activates pre-order features **only** when the shared DB
  actually carries the contract columns (once-per-table diagnostic when missing).
- **`supabase/migrations/014_preorder_storefront_adapter.sql`** — the PROPOSED, additive,
  idempotent schema (products fields, store_settings switch, order-item snapshot/status/
  tracking columns, and a backward-compatible `create_checkout_order(..., p_pre_order jsonb
default null)` replacement that validates acknowledgements server-side). **NOT APPLIED** —
  applying it (or the Admin session's equivalent) is an owner/Admin action.
- **Reconciliation procedure** — when the Admin session lands its real schema, compare it to
  §3.1; if names differ, update ONLY `preorder-contract.ts` (+ the 014 file to match or drop
  it in favour of the Admin migration). No other storefront file references pre-order field
  names.

**Fail-closed semantics (both states):**

| Shared-DB state                                                     | Storefront behaviour                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract columns absent                                             | Exactly today's experience: all products in-stock fulfilment; no badges; checkout unchanged. Pre-order APIs return `preOrderReady: false`.                                                                                                                   |
| Contract columns present                                            | `fulfilment_type` authoritative; `PRE_ORDER` products require acknowledgement, get badges/estimates/messages; in-stock flow unchanged. Global `store_settings.pre_order_enabled = false` forces everything to the in-stock presentation (Admin kill switch). |
| Columns present but data invalid (e.g. PRE_ORDER without estimates) | Product treated as **not purchasable** (safe fallback), error logged — never silently sold as in-stock.                                                                                                                                                      |

### 3.1 Provisional contract (to confirm against the Admin session's real schema)

```
products.fulfilment_type        text    'IN_STOCK' | 'PRE_ORDER'   (default 'IN_STOCK')
products.pre_order_enabled      boolean (per-product switch, default false)
products.pre_order_estimate_min_days  int   1..120   (required when PRE_ORDER)
products.pre_order_estimate_max_days  int   1..180   (required when PRE_ORDER)
products.pre_order_message      text    public message (default '')

store_settings.pre_order_enabled boolean (global Admin kill switch, default false)

order_items.fulfilment_type     text    snapshot at purchase
order_items.fulfilment_status   text    11-state pre-order vocabulary or local states
order_items.fulfilment_history  jsonb   [{status, at, note?}] verified updates only
order_items.pre_order_ack_at    timestamptz
order_items.pre_order_ack_text  text    exact acknowledged sentence
order_items.estimated_delivery_start / _end  date   snapshot of the range shown
order_items.supplier_tracking_number / _url  text
order_items.local_tracking_number / _url     text   (e.g. Speedaf)
order_items.tracking_updated_at             timestamptz
```

Pre-order fulfilment status vocabulary (Part 3.1, stored as snake_case keys):
`pre_order_confirmed → waiting_for_supplier → ordered_from_supplier →
awaiting_supplier_dispatch → in_transit → arrived_nigeria → with_speedaf →
out_for_delivery → delivered`, plus `delayed` and `cancelled_refunded` as exceptions.
Only Admin writes fulfilment progress; the storefront displays verified values and never
fabricates transitions. `orders.status` keeps its existing 6-state local flow untouched.

## 4. Product data integration (public-only guarantee)

The storefront reads published products through the existing catalog layer
(`products` + `product_images` + `product_variants` + `product_variant_options`), which
already enforces `active` filtering and category joins. The adapter adds only the public
pre-order fields of §3.1. Supplier purchase costs, supplier shipping costs, estimated
profit, supplier URLs and internal Admin notes live in `nextvo_admin_product_details` /
`orders.admin_note` / `orders.follow_up_at` and are **never selected** by storefront code
(order views use explicit column lists or safe RPC jsonb, never `select *`).

## 5. Missing Admin dependencies (blocking real activation)

1. Admin session must commit/apply its pre-order schema (or approve §3.1 / migration 014).
2. Owner must apply the agreed migration to the shared Supabase project (storefront will
   not apply SQL to production).
3. Admin confirmation of: fulfilment status vocabulary, tracking field semantics
   (supplier vs last-mile), and who writes `fulfilment_history` entries.
4. Notification templates for pre-order stages (Admin-side `nextvo_notification_rules`)
   — storefront display already conforms to `nextvo_notification_log`.

## 6. Performance & live-data approach (Part 1.5)

No new catalogue scans: pre-order fields ride along the existing product selects (one
query). Schema detection is cached per process. Delivery date ranges are computed
client/server-side from two ints (no extra queries). Notification display reads only the
current order's log entries (indexed by `order_id`). Admin product updates flow to the
storefront automatically (force-dynamic pages + `/api/catalog/verify` revalidation), so
pre-order changes need no manual recreation.

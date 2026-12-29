# NEXTVO Pre-Order Admin ↔ Storefront Integration

**Review date:** 2026-12-12
**Storefront branch:** `arena/86111e79-dropshipping-storefront`
**Admin source inspected read-only:** `AKIRA14-sys/nextvo-admin`, `main` at `dca8d79c9176ceaa18dbe7b76d99493b973debb0`
**Database access:** none. This is a repository and schema review, not a live Supabase inspection. Migration 017 has not been executed, deployed, or browser-verified; the live state of proposed migration 014 is also unknown.

## 1. Source-of-truth decision

The Admin repository already owns the pre-order product configuration, purchase-time fulfilment snapshots, event history, and verified-payment confirmation trigger. The Storefront must consume those structures rather than create a parallel fulfilment model.

There is **no verified global pre-order purchase switch** in the inspected Admin code:

- `nextvo_store_settings` has a `preorder` JSON row for operational settings such as the sales threshold; it is not a Storefront purchase switch.
- The Control Center `store_settings` allowlist contains payment, delivery, promotion, return, and video settings, but no pre-order enablement field.
- The purchase control is per product: `products.fulfilment_type` and `products.preorder_enabled`.

Do not add `store_settings.preorder_enabled`, a client global snapshot, or a second global gate. A future global business rule would need a separately approved Admin schema and write path.

## 2. Verified Admin contract

| Area | Inspected Admin structure and meaning |
| --- | --- |
| Product mode | `public.products.fulfilment_type`: exact lowercase `in_stock` or `pre_order`; `is_preorder` is generated from it. |
| Product pause switch | `public.products.preorder_enabled`: whether new pre-orders are accepted for that product. |
| Estimates | `preorder_delivery_min_days` (default 14) and `preorder_delivery_max_days` (default 25). Admin permits non-negative values and requires `max >= min`; zero is valid. |
| Public message | `products.preorder_message`; this is public configuration, not an internal supplier note. |
| Private economics | `nextvo_admin_product_details.preorder_supplier_cost_ngn` and `preorder_supplier_shipping_cost_ngn`, plus generated/derived totals and profit. Never expose these to customers. |
| Purchase snapshot | `nextvo_order_item_fulfilment`, one row per captured pre-order item. It snapshots type, estimates/message, economics, status, tracking, and delivery dates at purchase. |
| Capture trigger | `nextvo_capture_preorder_fulfilment()` runs after `order_items` insert and creates a snapshot only for pre-order products. A null snapshot status means captured but not payment-confirmed. |
| Event log | `nextvo_order_fulfilment_events`: `order_id`, `order_item_id`, `event_type`, `from_status`, `to_status`, `detail`, `actor_id`, `actor_kind`, `created_at`. It is append-only for browser roles. |
| Payment ledger | `nextvo_verified_payments`: provider/reference/order/amount/currency/method/status/created/verified fields, with unique `(provider, payment_reference)` and verified timestamp consistency. |
| Confirmation trigger | Admin's `nextvo_mark_preorder_confirmed()` advances null pre-order snapshot statuses to `preorder_confirmed` for verified ledger rows. Migration 017 replaces that function with the same transition plus full-settlement/reference guards, because Admin's webhook can record a partial POD commitment. |

The inspected Admin schema has no `carrier_name`, `estimated_delivery_start`, or `estimated_delivery_end` fields on the fulfilment snapshot. Use the actual estimate/date fields listed above.

## 3. Storefront normalized contract

`src/lib/preorder-contract.ts` is the display/normalization boundary. It does not rename database columns in SQL.

| Admin/database field | Storefront normalized property |
| --- | --- |
| `fulfilment_type` | `PreorderInfo.fulfilmentType` |
| `preorder_enabled` | `PreorderInfo.preorderEnabled` |
| `preorder_delivery_min_days` | `PreorderInfo.minDeliveryDays` |
| `preorder_delivery_max_days` | `PreorderInfo.maxDeliveryDays` |
| `preorder_message` | `PreorderInfo.preorderMessage` |

The old provisional names `pre_order_enabled`, `pre_order_estimate_min_days`, `pre_order_estimate_max_days`, and `pre_order_message` are not Admin schema names and must not be added as duplicate columns.

### Schema-state behavior

| Shared database state | Storefront behavior |
| --- | --- |
| Untouched legacy schema (no `fulfilment_type`) | Existing in-stock catalogue/checkout remains unchanged; pre-order features are not activated. |
| Type-only or partial contract | In-stock rows may remain available, but pre-order rows are hidden or rejected because their configuration cannot be verified. |
| Complete normalized contract | Only exact lowercase `pre_order`, `preorder_enabled = true`, and a valid ordered estimate range are purchasable. |
| Paused but valid pre-order | Remains identifiable in catalogue/sitemap data with an unavailable state; it cannot be added or checked out. |
| Malformed pre-order configuration | Hidden/rejected and never silently sold as in-stock. Unknown probe/query failures fail closed. |
| Uppercase historical values | May be normalized for historical display only; they never activate a product or checkout line. |

The schema probe is cached per server process. Product rows and the per-product pause value are re-read for catalogue/checkout decisions; a schema migration requires the normal server restart/revalidation process.

## 4. Checkout and payment flow

1. `POST /api/orders/create` authenticates the user and reloads fresh product, category, variant, price, currency, publication, and fulfilment rows. Browser cart snapshots are not proof of availability.
2. A pre-order requires exact type, enabled state, valid estimates, and a per-line acknowledgement. The server rebuilds the canonical acknowledgement from fresh database estimates; client-supplied estimates, prose, statuses, and snapshots are not authoritative.
3. Only valid pre-order lines bypass physical product/variant stock. Active/published checks, required variant selection, the 20-unit line cap, NGN/payment rules, credits, promotions, shipping, and POD behavior remain in force.
4. The route calls `create_checkout_order` with `p_profile_id` and, when pre-order lines exist, the proposed `p_pre_order` argument. Pure in-stock carts retain the legacy five-argument call shape.
5. Migration 017 provides a six-argument checkout function and a five-argument compatibility wrapper. It locks the submitted product rows before validation and Admin capture, rechecks configuration and exact canonical acknowledgement, verifies that Admin captured each snapshot, and appends the accepted acknowledgement to the Admin event log. Checkout and payment routes use a fresh schema probe rather than a stale process-lifetime legacy result.
6. Migration 017 also overrides `finalize_paid_paystack_order(text,bigint,text)` using migration 010's payment/POD behavior. It skips physical stock reservation only for lines whose **purchase-time Admin snapshot** is `pre_order`; ordinary lines retain the existing stock behavior. Finalization resolves one reference across both initial and balance columns and rejects same-row or cross-order ambiguity before changing an order.
7. `recordVerifiedPaystackPayment` calls the service-role-only `record_verified_paystack_payment(text,uuid,bigint,text)` after Paystack verification/finalization. The SQL function checks reference ownership, currency, required settlement amount, and full settlement. An initial partial POD commitment is not confirmation evidence; a final balance reference is required after a partial commitment.
8. Signed webhooks, initial verification, balance verification, and paid-order retries use the same idempotent ledger path. A paid retry re-verifies with Paystack instead of trusting `orders.payment_status` or skipping a previously failed ledger write. A webhook ledger failure returns 500 so Paystack retries; an unknown schema returns 503 before finalization.

Migration 017 also replaces Admin's confirmation trigger function with full-settlement, matching-reference, currency, and amount checks. This closes the race where Admin's signed webhook records a partial POD commitment before Storefront finalization. If Admin's webhook wrote the ledger first, the Storefront's idempotent retry re-fires the guarded trigger after finalization without rewriting the verified evidence. Keep Paystack's Dashboard webhook pointed at the Storefront `/api/webhooks/paystack` route, as documented in the README. The Storefront must not restore the removed app-side `markPreOrderItemsConfirmed*` helpers.

## 5. Customer-safe order reads

Account detail/history use `get_storefront_order_fulfilment(uuid[])`, a security-definer function with an SQL ownership check against `auth.uid()`. It is executable by `authenticated`, not by `anon` or the public role.

The projection returns customer-safe snapshot type/status, estimates/message, product/variant labels, estimated/actual dates, supplier tracking number, Nigerian Speedaf tracking number/URL, last verified tracking update, and selected event type/status/timestamp fields.

It deliberately excludes:

- supplier costs, selling-price economics, estimated profit, and private product details;
- supplier tracking URLs (even if an old row happens to contain one; the display reader ignores them);
- raw event `detail`, actor data, admin notes, and private settings.

`src/lib/order-fulfilment.ts` merges only that projection into explicitly selected customer order rows. Direct customer reads of Admin fulfilment/event tables are not an acceptable substitute.

Admin status codes remain stored values. Display aliases include `preorder_confirmed → pre_order_confirmed`, `waiting_to_order → waiting_for_supplier`, `in_transit_from_china → in_transit`, and `arrived_in_nigeria → arrived_nigeria`; cancelled/refunded remain distinguishable in raw history even when sharing a display exception label.

## 6. Migration 017 manual review and rollback

`supabase/migrations/017_preorder_storefront_admin_adapter.sql` is a **new repository-reviewed draft; it has not been applied**. The committed `014_preorder_storefront_adapter.sql` remains unchanged and is obsolete; do not apply it as part of this repair. Live schema/RLS and migration-history review is still required before an owner applies 017:

- Apply/verify Storefront migrations 010 and 011 and Admin foundation/capture migrations `20261217100000` and `20261217110000` first. The draft checks the Admin tables, capture function/trigger, and five product columns and fails closed if they are absent.
- Review the live function signatures and existing data/RLS before execution. Do not assume the repository-only checks prove live compatibility.
- Confirm the six-argument checkout signature, five-argument wrapper, finalizer signature, ledger signature, and safe-read signature are the intended ones.
- Confirm the transaction, product row locks, snapshot guard, canonical acknowledgement, pre-order stock exemption, finalizer snapshot skip, guarded Admin confirmation trigger, ledger locking/idempotency, and service-role/authenticated grants.
- Test Pay Now, mixed-cart, POD commitment, final balance, repeated webhook, Admin-webhook-before-finalization, and paid-retry paths against a staging database.
- Confirm customers cannot read private costs/profit, raw event details, supplier URLs, or another user's orders through the safe RPC.

### Exact manual Supabase steps (owner/staging only; not run here)

1. Inspect the target project's migration history in Supabase/CLI. Confirm whether `014_preorder_storefront_adapter.sql` was ever applied. **Do not apply it.** If its obsolete objects are already present, stop and review cleanup with the owner; do not delete order, fulfilment, or payment data.
2. In a dedicated staging project, apply the existing Admin prerequisites in this order: `20261217100000_nextvo_preorder_foundation.sql`, then `20261217110000_nextvo_preorder_capture.sql`. Apply any later Admin migrations required by the deployed Admin version as well; inspect them rather than assuming their state.
3. Open `supabase/migrations/017_preorder_storefront_admin_adapter.sql` in the Supabase SQL Editor, review the complete transaction, and run it once only after the prerequisite and live-signature checks above pass.
4. Confirm the deployed signatures read-only with:
   ```sql
   select p.proname, pg_get_function_identity_arguments(p.oid)
   from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in (
       'create_checkout_order',
       'finalize_paid_paystack_order',
       'record_verified_paystack_payment',
       'get_storefront_order_fulfilment'
     )
   order by p.proname, pg_get_function_identity_arguments(p.oid);
   ```
   Confirm the six-argument `create_checkout_order(..., uuid, jsonb)`, its five-argument wrapper, and the other three signatures before calling them from the Storefront.
5. Run the staging cases in `tests/database/README.md`, including two-user RLS/privacy checks, mixed carts, POD commitment/final balance, repeated webhooks, and Admin-webhook-before-finalization. Only after those pass should an owner deploy the Storefront and apply the same reviewed migration to production.

Rollback must restore migration 011's five-argument checkout body, migration 010's finalizer, and Admin capture migration `20261217110000`'s original confirmation function. Then drop only the six-argument checkout, ledger RPC, and safe-read RPC introduced by 017. Do not drop Admin tables, triggers, events, snapshots, or ledger history.

## 7. Verification boundary

Repository checks cover TypeScript, lint, focused pre-order/cart/order/API tests, catalogue fallback behavior, and static SQL parsing. They do **not** execute PostgreSQL/PLpgSQL, inspect live Supabase schema/RLS, deploy the migration, or perform real browser/mobile verification. Those remain owner/staging checks.

# Supabase database checks (staging only)

Apply the reviewed base migrations `001` through `009` in numerical order, excluding the obsolete proposed pre-order adapter `014`, then run `supabase/seed.sql` (or run `npx supabase db reset` locally with `supabase/config.toml` only when the reviewed migration list explicitly excludes obsolete `014`).

Verify in a dedicated non-production Supabase project:

1. **Public read-only catalog & shipping zone access:** Anonymous (`anon`) and signed-in (`authenticated`) roles can `select` only `active = true` rows from `categories`, `subcategories`, `products`, `product_images` (only where parent product is active), `product_variants` (only where both variant and parent product are active), `shipping_zones`, and current `store_promotions`. Neither role can insert, update, or delete catalog/shipping rows or upload to the `product-images` storage bucket.
2. **Legacy public RPC removal & order write lockdown:** Confirm `public.create_public_order` and `public.track_public_order` do not exist (dropped in migration `005`). Direct `insert`/`update`/`delete` on `orders` and `order_items` must fail for `anon` and `authenticated`, and `create_checkout_order`, `finalize_paid_paystack_order`, and `mark_failed_paystack_order` are executable only by `service_role`.
3. **Account isolation (`auth.uid()` RLS):** Using two distinct authenticated test users, confirm each user can read/write only their own `profiles` (`full_name` and `phone` columns only on update), `customer_addresses`, `cart_items`, and `wishlist_items`, and can `select` only their own `orders` and `order_items`.
4. **Controlled RPCs:** Verify `set_default_customer_address(uuid)` switches the caller's default address atomically and rejects another user's address ID (`42501`), and `get_public_bestseller_counts(integer)` returns only aggregate `product_id` and `paid_units` for active products on `payment_status = 'paid'` orders without exposing customer or order fields.

## Pre-order payment adapter (new migration 017)

After applying the Storefront and Admin prerequisite migrations in a dedicated staging project, exercise these cases with test Paystack references:

- A pending order with `balance_due_ngn = 0` must still be verified and finalized; it must not take the settled shortcut.
- A `paid` order with a nonzero or invalid balance must be rejected by verification instead of being reported as settled.
- A null finalizer result must not produce verified ledger evidence.
- Repeating a finalized payment must not decrement physical stock twice. Repeating a verified ledger write must preserve its verification timestamp and must not duplicate confirmation events.
- A partial POD commitment may be recorded as evidence but cannot confirm pre-order snapshots. The separate balance reference must settle the remainder before confirmation.
- A paid order with an unresolved balance rejects an initial-reference retry; a verified balance reference can reconcile it without another stock decrement.
- Wrong currency, insufficient amount, a null/empty reference, a same-row initial/balance reference collision, and a cross-order reference collision must fail before settlement.
- Simulate the Admin webhook writing verified evidence before Storefront finalization. The later idempotent retry must repair evidence and confirm only after full settlement.
- Confirm the safe customer RPC excludes private costs, raw event details, supplier URLs, and other users' orders.

The route regressions in `tests/components/api-routes.test.ts` cover the corresponding API branches. An isolated temporary PGlite run also executed the extracted finalizer, ledger, and confirmation-trigger bodies with 10 passing cases; repeat the full migration, RLS, grants, and real Paystack/browser checks in staging before deployment.

# Supabase database checks (staging only)

Apply migrations `001` through `009` in numerical order, then run `supabase/seed.sql` (or run `npx supabase db reset` locally with `supabase/config.toml`).

Verify in a dedicated non-production Supabase project:

1. **Public read-only catalog & shipping zone access:** Anonymous (`anon`) and signed-in (`authenticated`) roles can `select` only `active = true` rows from `categories`, `subcategories`, `products`, `product_images` (only where parent product is active), `product_variants` (only where both variant and parent product are active), `shipping_zones`, and current `store_promotions`. Neither role can insert, update, or delete catalog/shipping rows or upload to the `product-images` storage bucket.
2. **Legacy public RPC removal & order write lockdown:** Confirm `public.create_public_order` and `public.track_public_order` do not exist (dropped in migration `005`). Direct `insert`/`update`/`delete` on `orders` and `order_items` must fail for `anon` and `authenticated`, and `create_checkout_order`, `finalize_paid_paystack_order`, and `mark_failed_paystack_order` are executable only by `service_role`.
3. **Account isolation (`auth.uid()` RLS):** Using two distinct authenticated test users, confirm each user can read/write only their own `profiles` (`full_name` and `phone` columns only on update), `customer_addresses`, `cart_items`, and `wishlist_items`, and can `select` only their own `orders` and `order_items`.
4. **Controlled RPCs:** Verify `set_default_customer_address(uuid)` switches the caller's default address atomically and rejects another user's address ID (`42501`), and `get_public_bestseller_counts(integer)` returns only aggregate `product_id` and `paid_units` for active products on `payment_status = 'paid'` orders without exposing customer or order fields.

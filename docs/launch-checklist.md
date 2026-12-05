# NEXTVO store launch checklist

Before opening the storefront to shoppers:

- [x] Confirm the store name: **NEXTVO**. Choose the supported currencies and shipping countries before launch.
- [ ] Create a Supabase project; apply migrations `001`–`009` in order, then run `supabase/seed.sql` for the 14 departments and their subcategories. The seed includes no products, shipping rates, or fabricated sales data.
- [ ] Configure email OTP, password recovery redirect URLs (`/reset-password` and `/api/auth/redirect`) and test Remember me/session-only behavior.
- [ ] Publish accurate products with verified price/currency, stock, options, specifications, supplier details, permitted product images and descriptions.
- [ ] Test the live catalog, header typeahead (mouse and keyboard), department search, category/subcategory filters, product variants, gallery, cart and device/account wishlist behavior.
- [ ] Test account ownership with two separate test accounts. Verify profiles, addresses, carts, wishlists and private order history remain isolated.
- [ ] Configure the actual support inbox, optional HTTPS social profile links, delivery coverage/charges/estimates, returns/refunds, privacy/retention/deletion notice, terms and required consumer disclosures.
- [ ] Confirm promotions, sale prices, featured/new-arrival labels and bestseller counts use genuine store data.
- [ ] Insert and activate verified Nigerian state delivery zones in `public.shipping_zones` (e.g. Lagos vs. nationwide fallback), add server-only `SUPABASE_SERVICE_ROLE_KEY` and `PAYSTACK_SECRET_KEY`, set the Paystack webhook URL to `https://<your-domain>/api/webhooks/paystack`, and test end-to-end `sk_test_` checkout, callback verification (`/checkout/verify`), webhook signature verification, and stock deduction before switching to `sk_live_`.
- [ ] Configure email notifications and fulfilment/order updates only after a verified order workflow exists.
- [ ] Connect the GitHub repository to Vercel, add public Supabase values and the actual HTTPS site URL, and confirm a production deployment.
- [ ] Check phone layouts, keyboard navigation, drawer focus/Escape behavior, accessibility labels, image alt text, metadata, `robots.txt`, `sitemap.xml`, password recovery and no-catalog/error states.
- [ ] Enable search indexing only after the owner approves it and the real listings and customer policies are ready. Review applicable privacy, consumer, product-safety, tax and warranty requirements for each market.

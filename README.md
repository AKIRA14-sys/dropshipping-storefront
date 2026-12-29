# NEXTVO — multi-category storefront

NEXTVO is a responsive online retail storefront built with Next.js, React, TypeScript, Supabase and Vercel. Its clean light retail interface combines marketplace merchandising (top assurance bar, instant-typeahead search, horizontal category & deals ribbon, hero bento showcase, trust strip, and 4-column retail footer) with modern brand polish (studio-framed product cards, department drawer, and a five-destination mobile bottom bar).

The catalog starts with 14 departments—Phones & Mobile Devices, Computers & Laptops, Gaming, Electronics, Home Appliances, Fashion & Clothing, Beauty/Skincare/Personal Care, Anime & Collectibles, School & Office Supplies, Sports & Outdoor, Toys/Kids/Baby, Home/Furniture/Living, Automotive Accessories, and Travel & Lifestyle. Department and subcategory records are database-driven; owners can add more departments without changing a closed TypeScript union.

## Current status

The source project is in the existing GitHub repository, while live Supabase and Vercel production services remain owner-connected outside this workspace. No sample products, prices, reviews, stock, or sales are seeded. Product cards and product detail pages appear only for active owner-published catalog records. Categories remain browsable while empty, with a distinct message for an unconfigured catalog, a failed catalog request, and a genuinely empty inventory.

Customers can explore as guests, keep a device-based cart and wishlist, or use Supabase Auth for an account whose profile, saved addresses, cart, wishlist, and private order history are protected by row-level security. Wishlist lives alongside the bag in the Cart destination. **Paystack server-verified NGN checkout + Nigerian state shipping rate calculator** is built in and fails closed until configured: when `PAYSTACK_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and active `public.shipping_zones` rows are set, signed-in customers can select a Nigerian delivery state, see live shipping rates and free-shipping thresholds, pay securely via Paystack (Card, Bank Transfer, USSD), and have their payment verified server-side via both callback (`/api/orders/verify`) and HMAC-SHA512 webhook (`/api/webhooks/paystack`) before any order is marked `paid` or stock is deducted. When unconfigured, checkout remains safely in preview mode.

The supplied photographs are used only as category artwork where configured; they are never treated as a product listing. Real product photos, prices, stock, variants, descriptions, supplier details, promotions, shipping terms and support contact must be supplied and verified by the store owner.

## Project structure

```text
.github/workflows/ci.yml         Automated PR/push verification (format, lint, typecheck, test, build)
public/                          NEXTVO logo variants, favicon and category artwork
src/app/                         Home, Explore, category, product, account and API routes
src/components/layout/           Header search, department drawer, logo, footer and mobile nav
src/components/home/             Live-product spotlight, departments and catalog collections
src/components/categories/       Department artwork and visual fallbacks
src/components/products/         Product cards, filters, gallery, wishlist and purchase controls
src/components/cart/             Combined cart/wishlist views, state shipping calculator and Paystack checkout
src/components/account/          Protected profile, addresses and private order history
src/components/auth/             Sign-in, OTP sign-up, account gate and password recovery forms
src/context/                     Auth, cart and wishlist state
src/hooks/                       Cart and catalog-filter hooks
src/lib/                         Supabase, Paystack, shipping calculator, live catalog queries, SEO and helpers
src/data/                        Offline category presentation fallback; no product inventory
src/config/                      NEXTVO identity, currency and optional public links
supabase/config.toml             Local Supabase CLI configuration
supabase/migrations/             Nine ordered schema/security/checkout migrations
supabase/seed.sql                14 departments and subcategories only
tests/                           Automated Vitest unit/component tests and staging smoke checklists
```

## Run and verify locally

Requires Node.js 20.9 or later and npm.

```bash
npm ci
cp .env.example .env.local
npm run dev
```

The site can be previewed without Supabase; the catalog then remains empty and no fake listings are shown. Before publishing changes, run:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm audit
npm run build
```

GitHub Actions (`.github/workflows/ci.yml`) runs formatting, ESLint, TypeScript, Vitest unit/component tests and the Next.js production build automatically on pushes to `main` and pull requests.

## Supabase setup

1. Create/select the store's Supabase project. Apply the reviewed Storefront migrations in `supabase/migrations/` in numerical order, excluding the obsolete proposed `014_preorder_storefront_adapter.sql`, then run `supabase/seed.sql` (or use the Supabase CLI with `supabase/config.toml` via `npx supabase db reset` only with an explicit reviewed migration list that excludes `014`). The seed creates only the 14 departments and their subcategories—no products, inventory, shipping rates, promotions, reviews, orders or customer data. Migration `007` upgrades legacy category records without changing their IDs, adds category artwork URLs, and keeps legacy category links working through Next.js redirects; migration `008` adds ISO `currency_code` constraints and order currency columns; migration `009` adds `public.shipping_zones` and `service_role`-only Paystack checkout & idempotent stock-deduction RPCs. **Pre-order setup:** do not apply the obsolete proposed `014_preorder_storefront_adapter.sql`. Apply Admin's `20261217100000_nextvo_preorder_foundation.sql` and `20261217110000_nextvo_preorder_capture.sql`, then review/apply the new `017_preorder_storefront_admin_adapter.sql` as described in `docs/preorder-admin-integration.md`; migration `011` remains unchanged. Live migration history must be checked first because no live Supabase state is available here.
2. In **Project Settings → API**, copy the project URL and anon/publishable key into `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`). Copy the secret `service_role` key into server-only `SUPABASE_SERVICE_ROLE_KEY`. Never add a service-role or Paystack secret key to a `NEXT_PUBLIC_` variable, this repository or the browser.
3. In **Authentication → URL Configuration**, set the deployed site URL and include `/reset-password` (and `/api/auth/redirect` if used) in the allowed redirect URLs. Enable email OTP and password sign-in, configure the email template to deliver a six-digit verification code, then test sign-up, sign-in, recovery, Remember me, sign-out, account isolation and saved-item sync.
4. Add a product only when the owner has accurate current price/currency, stock, options, variants, category/subcategory, product attributes, permitted photos and verified description. Upload actual product photos to the `product-images` bucket in Supabase Storage; shoppers have read-only access. Set featured/new-arrival flags and promotions only when deliberate and current.
5. Use a separate Supabase test project to verify public catalog reads, search/filter results, image display and private account data. Customer profiles, addresses, carts, wishlists, orders and order items are protected by `auth.uid()`-based RLS. The original public order-creation and email/tracking RPCs have been revoked and removed.

### Orders, shipping zones, and Paystack checkout

Checkout fails closed by default and opens automatically when all three conditions are met:

1. `SUPABASE_SERVICE_ROLE_KEY` is configured on the server.
2. `PAYSTACK_SECRET_KEY` (`sk_test_...` in staging or `sk_live_...` in production) is configured on the server.
3. At least one active row exists in `public.shipping_zones` (for example, a Lagos zone and an `is_fallback = true` nationwide zone with your real courier fees, free-shipping thresholds, and estimated business days).

Configure your Paystack Dashboard webhook URL to `https://<your-domain>/api/webhooks/paystack`. Every order is created on the server (`POST /api/orders/create`) using live Supabase catalog prices, live stock validation, and the matched `shipping_zones` rate for the customer's Nigerian state. Orders start in `status = 'awaiting_payment'` / `payment_status = 'pending'` and transition to `paid` (with row-locked idempotent stock deduction and server cart clearing) only after Paystack transaction verification (`POST /api/orders/verify`) or a valid HMAC-SHA512 `charge.success` webhook (`POST /api/webhooks/paystack`). With the Admin pre-order adapter installed, verified ledger writes are idempotent and a ledger failure returns a retryable webhook error rather than being acknowledged. Public unauthenticated tracking (`/api/orders/track`) remains closed (`410 Gone`) in favor of authenticated `/account/orders`.

## Vercel deployment

The existing source repository is [AKIRA14-sys/dropshipping-storefront](https://github.com/AKIRA14-sys/dropshipping-storefront). To deploy:

1. In Vercel, choose **Add New → Project → Import Git Repository** and select `AKIRA14-sys/dropshipping-storefront`.
2. Keep the detected framework as **Next.js**, root directory `./`, and production branch `main`.
3. Add the public environment values from `.env.example`, including the confirmed store name **NEXTVO**, currency and public Supabase values. Set `NEXT_PUBLIC_SITE_URL` to the actual HTTPS production domain.
4. Deploy and check Home, Explore, department, search, product, account, Cart/Wishlist, checkout-preview, help and mobile-navigation routes. Verify catalog errors fail closed and checkout remains closed.
5. Leave `NEXT_PUBLIC_INDEXING_ENABLED=false` until the live catalog, customer policies and production domain are ready. Enable it only with a real HTTPS `NEXT_PUBLIC_SITE_URL`; the code rejects placeholder and local hosts. Add Google verification only after Search Console setup.

## Brand, currency and editing

- **NEXTVO** is the confirmed brand. It can be changed later with `NEXT_PUBLIC_STORE_NAME`.
- `StoreLogo` and the matching SVGs (`public/logo.svg`, `logo-dark.svg`, `logo-light.svg`, `logo-icon.svg`, and `favicon.svg`) share the custom geometric mark and blue-violet palette.
- Typography uses self-hosted DM Sans (`@fontsource-variable/dm-sans`) with no external Google Fonts requests at runtime or build time.
- `NEXT_PUBLIC_STORE_CURRENCY` sets a store default; each product and order uses its stored ISO currency code. Mixed-currency bags show separate subtotals without conversion.
- Set `NEXT_PUBLIC_SUPPORT_EMAIL` only to an inbox the owner controls. Contact pages do not claim to submit an unconnected form.
- Optional Instagram, TikTok and Facebook links appear in the footer and contact page when an owner supplies valid HTTPS profile URLs.
- Newsletter and customer reviews remain omitted until an email service and moderation/data process are configured.

The repository is the permanent source of truth. Do not commit credentials or private customer data. See [`docs/launch-checklist.md`](docs/launch-checklist.md) and `tests/` for automated and manual checks.

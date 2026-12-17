# NEXTVO Storefront — Comprehensive Audit (Phase 2)

Date: 2026-12-12 · Branch: `arena/166ce44c-dropshipping-storefront` (branched from `main@1ebd047`) ·
Auditor: coding agent · Method: full repository reading, SQL migrations 001–013 read,
test-suite review, targeted source greps, prior browser QA evidence (Stage 1: 82/82,
Stage 1.1: 18/18, Stage 2: 245 unit tests). Nothing below is marked broken merely
because it differs from another implementation.

---

## 1. Architecture overview

- **Framework:** Next.js 16.4.6 (App Router, Turbopack), React 19.1, TypeScript 5.8,
  ESLint 10, Prettier 3, Vitest 5 + @testing-library. No CSS framework; hand-authored
  CSS with named design tokens (`docs/design-system.md`).
- **Data:** Supabase (Postgres + RLS). Server data access via
  `src/lib/supabase/server.ts` (`getSupabaseAdminClient` is **server-only** —
  verified: any client import throws `server-only`).
- **Rendering:** home/search/category/product = `dynamic = "force-dynamic"` (RLS needs
  request auth); account/checkout = static + client-side data loading. Pre-generated
  catalogue sitemap from live data; `metadataBase` set. Fixed hydration-causing
  viewport width bug resolved in Stage 2.
- **Catalogue layer** (`src/lib/products.ts`, `categories.ts`, `product-mapper.ts`):
  defensive category/subcategory resolution (`safeCategory`/`safeSubcategory`,
  name-join helpers for nested-table permission failures), sort-preserving
  `selectWithVariantOptions` fallback, pagination capped at 5,000 items, 30-min
  catalog audit cache. Stage 2 built the error-vs-empty distinction for category
  and explore pages + `CatalogEmptyState`.
- **Cart:** `CartContext` — guest `localStorage` persistence with device token,
  per-user keys, mirror-table merge (`mergeCartMirrors`, `mergeCartRows`), remote
  sync via `upsert(..., onConflict: "user_id,product_id,variant_key")` and stale-row
  deletion; variant-aware lines. Encoded in `tests/unit/cart-utils.test.ts`.
- **Checkout:** `api/orders/create` (auth required, payload caps, UUID validation,
  **server-side variant + stock gate** via `validateOrderLines` before the
  `create_order_with_items` RPC), `api/orders/verify`, signed Paystack webhooks
  (`X-Paystack-Signature`), pay-on-delivery with rider balance flow + QR
  (`api/orders/balance`, `pay-balance/[token]`).
- **Assistant (NEZUKO):** AI sales assistant + voice (Fish Audio TTS) with
  Stage 3 privacy-preserving analytics (`assistant-analytics.ts` — sha256 device
  tokens, no content storage, forward-only voice session state machine, once-per-table
  missing-migration diagnostics).

## 2. Features verified working (through code + tests + prior QA)

| Area                                                 | Evidence                                                                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Design system / branding                             | `docs/design-system.md` tokens, DM Sans, NEXTVO palette; visual QA deltas ≤ 0.05px (Stage 1.1)              |
| Hero 3D float (`PerspectiveCorrectedProduct`)        | CSS-only, JS-perspective correction with measured deltas; `motion-system.test.ts` enforces banned libraries |
| Product data mapping (reviewed `products-v2` format) | `product-mapper.ts` + `product-variants.test.ts` (options auto-grouping)                                    |
| Variant selection (colour→image, size, No Options)   | `variant-selection.ts`, `VariantSelector.tsx`, `variant-image.ts` (spec-locked)                             |
| Cart merge / guest persistence / variant lines       | `cart-utils.test.ts`, `CartContext.tsx`                                                                     |
| Server-side order + variant validation               | `order-variant-validation.ts` + tests; orders/create gates                                                  |
| Paystack integration                                 | `paystack.test.ts` (prices in kobo, SHA512 webhook sigs)                                                    |
| Shipping zones / fees / POD commitment fee           | `shipping.ts` + `shipping.test.ts`, `api/shipping/zones`                                                    |
| Store settings honesty (reviews, promo, owner info)  | `store-settings.ts` + tests; `HonestReviewsSection` renders configured `StoreReview[]` only                 |
| Assistant privacy / voice analytics                  | 276/276 tests green at `bf15d91` (Stage 3)                                                                  |
| SEO                                                  | sitemap, canonical, OG, structured data, `noindex` on search page                                           |

## 3. Defects and risks (severity · recommended fix)

| #   | Severity   | Defect                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Recommended fix                                                                                                                                                                                                                             |
| --- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **High**   | `selectWithVariantOptions` fallback only drops `product_variant_options`. If the `product_variants` embed itself fails (e.g. `permission denied for table product_variants`), **both** queries fail → real products become false 404s / catalogue gaps, and any product with required colour/size could be treated as a no-variant product in future fallbacks.                                                                                        | Extend the fallback ladder (drop `product_variant_options` → drop variant embeds entirely), mark result `variants_unverified`, gate purchase on verified variant data, surface a clear customer message, log the technical error (Phase 8). |
| D2  | **High**   | PDP maps DB errors to `notFound()` (`getProductBySlug` returns `undefined` on error) — a transient/permission error renders as "404 — page may have been removed".                                                                                                                                                                                                                                                                                     | Mirror the Stage 2 category-page fix: tri-state (product / not-found / **error**), 500 with actionable message on DB failure (regression scenario 16).                                                                                      |
| D3  | **Medium** | Homepage `Hero.tsx` hardcodes operational promises: "same-day Ibadan delivery when you order before 12pm, 2–3 days outside Ibadan", "Pay Now or Pay on Delivery", "3–5 Days Easy Return" — while `StoreSettings` carries `ibadanCutoffHour`, `ibadanSameDayNote`, `outsideIbadanDeliveryNote`, `podEnabled`, `podCoverage`, `returnWindowDaysMin/Max`, `returnPolicySummary`. Copy can contradict configured values (e.g. returns actually 7–14 days). | Render these promises from store settings only (Phase 5). Conditional POD claims on `podEnabled`/`podCoverage`.                                                                                                                             |
| D4  | **Medium** | Share bar has copy/WhatsApp/web-share but **no QR code**, although `qrcode` is a declared dependency and physical-store use ("Scan this QR") is an explicit scenario.                                                                                                                                                                                                                                                                                  | Add a product QR to `ShareProductButton` — encodes the public canonical product URL only (Phase 13).                                                                                                                                        |
| D5  | **Low**    | `IbadanTrustSection` and `HonestReviewsSection` rely on settings/DB sources (correct); homepage hero floats are JS-perspective (correct per Stage 1.1 constraint). No action.                                                                                                                                                                                                                                                                          | — (recorded so they are not "fixed" into regressions).                                                                                                                                                                                      |

## 4. Performance

- Images: next/image with remote loader + AVIF/WebP, `sizes` used broadly; catalogue
  pages fetch up to 5,000 rows once per request (acceptable at current scale; the cap
  exists deliberately — **not raised** to avoid unbounded memory; see §7).
- Search/suggestions route has throttling structure; catalogue audit cached 30 min.
- CLS: fixed-viewport bug removed in Stage 2 (hydration flicker eliminated).
- Recommendation: measure LCP/INP in a production deploy before making any perf
  claim; no perf claims are made in this audit.

## 5. UI / UX

- Strengths: consistent NEXTVO retail language, honest review section (settings-driven),
  empty states (Stage 2 `CatalogEmptyState`), quick view modal, recently viewed,
  delivery estimator, wishlist, mobile bottom nav + safe-area padding, WhatsApp float.
- Mobile coverage at 320–412px was visually verified in Stage 1/1.1 QA (grids, drawer,
  PDP). Phase 6/16 re-verification planned in this cycle at 320/360/375/390/412/768/desktop.
- Areas to watch during Phase 6 browser pass: header at 320px, variant selector chips
  touch targets (44px rule from ui-ux-pro-max), cart drawer safe-area on iOS-like
  notches, checkout form field zoom.

## 6. Database and migrations

- 012 migrations (001–012) + `013_nezuko_voice_and_usage.sql` (**NOT APPLIED** — owner
  action). Migration 007 was a destructive owner correction; 008 documents owner-applied
  RLS fix; 010 is the idempotent policy repair (safe re-run).
- Schema: `products` + `product_images` + `product_variants` (JSONB `options`) +
  `product_variant_options` (normalised searchable options), `cart_items`
  (unique `user_id,product_id,variant_key`), `orders`/`order_items` (variant-label
  restoration RPC `create_order_with_items`), shipping zones/fee config, store settings
  - reviews + promo runtime, Paystack webhook events.
- **No schema changes are proposed in this cycle.** All work uses the existing schema;
  the only pending migration remains 013 (owner-applied).
- Known external issue (recorded, not actionable from this repo): admin→storefront
  product visibility (admin-sync). Read-side verified safe (inner category join,
  active filters, cached catalog verify route); fix belongs to admin/RLS — **no admin
  changes made**.

## 7. Security

- Server-only admin client; auth enforced on order creation and account reads;
  Paystack webhook signature verification; pay-balance tokens are capability links;
  route body caps (4 KB) and UUID validation; no secrets in client bundles; Stage 3
  privacy guarantees (hashed device tokens, no assistant content in analytics).
- Client-submitted prices: `api/orders/create` receives totals but re-validates
  product/variant existence, stock and variant validity server-side through
  `validateOrderLines` + the `create_order_with_items` RPC (which re-checks
  everything); fulfilment never trusts browser-side state.
- Catalogue cap of 5,000: **audited and left unchanged** (deliberate guard; raising
  it needs DB-load testing first — recorded as a recommendation for the owner).

## 8. Accessibility

- Semantics: labelled sections/landmarks, `aria-*` on interactive controls
  (variant chips, drawer, calls), visible focus handling in modals, `prefers-reduced-motion`
  honoured in motion CSS, alt text on product imagery.
- Gaps to check in Phase 15 browser pass: colour-chip contrast rings, keyboard order in
  quick-view modal, form error announcement (`aria-live`) on checkout.

## 9. Missing / requested features

- Product QR share (D4) — missing, small, requested → implemented this cycle.
- `admin-sync` write-side repair — external (admin repo), documented only.

## 10. Dependency review

Runtime: `@supabase/supabase-js`, `@google/genai`, `lucide-react`, `next`, `qrcode`
(underused — see D4), `react`, `react-dom`, `server-only`. Dev: TS/ESLint/Prettier/
Vitest stack pinned. **No new dependencies required** for this cycle (QR uses the
already-installed `qrcode`). No Tailwind/Bootstrap/Three.js (consistent with the
design contract).

## 11. Test suite state

27 test files (19 unit + 8 component), 276 tests green at `bf15d91`. Notable
invariants pinned by tests: variant-image mapping contract, overlay z-index layout,
motion-library ban, store-settings fixture loading, cart merge semantics, order
variant validation, paystack signatures. Phase 16 adds regression tests for D1–D4
before fixing each.

## 12. Priority fix order (executed in Phase 3 plan)

1. D1 variant-query fallback + purchase safety (High)
2. D2 PDP DB-error ≠ 404 (High)
3. D3 settings-driven hero promises (Medium)
4. D4 product QR share (Medium)
5. Mobile/accessibility browser verification pass (Phase 6/15) with fixes only for
   confirmed defects.

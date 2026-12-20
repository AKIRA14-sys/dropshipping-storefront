# Storefront Progress Log (Phase 3)

## 2026-12-12

- Phase 0 complete: 19 workflow skills installed into `.agents/skills/` and verified
  (Superpowers `sp-*`, Addy Osmani set, anthropic `webapp-testing` +
  current `frontend-design`); `ui-ux-pro-max` installed/refreshed via official
  `npx ui-ux-pro-max-cli init --ai universal` (official `universal` identifier —
  no Arena platform id exists in the official docs, none invented); project-level
  agent instructions written to `AGENTS.md` with skill index + precedence rules.
- Phase 2 complete: `docs/storefront-comprehensive-audit.md` (architecture, verified
  features with evidence, defects D1–D4 with severity + recommended fix, perf/UI/UX/
  DB/security/a11y/dependencies review; 013 confirmed NOT APPLIED; no schema changes
  proposed; catalogue cap audited and deliberately left unchanged).
- Phase 3 complete: `tasks/storefront-plan.md`, `storefront-todo.md`, `storefront-progress.md`.
- Phase 4: design contract confirmed intact (`docs/design-system.md` verified; SF-03
  and SF-04 will reuse existing tokens only; no typography/colour changes planned).
- Next: implement SF-01 (TDD) onward per the ledger.

## 2026-12-12 (implementation)

- SF-01 DONE (TDD): catalog select fallback ladder in `src/lib/products.ts`
  (full → minus variant_options → minus product_variants [variantsUnverified] →
  base); all 10 query sites routed through it; `mapProduct(row, opts)` +
  `Product.variantsUnverified` flag; purchase safety in `AddToCartButton`
  (blocked control + customer message) and `ProductPurchasePanel`
  (no fake selector, honest availability text, `handleAddToCart` +
  `canDirectCheckout` gated). Tests: `tests/unit/product-fallback.test.ts`
  (10), `tests/components/variants-unverified.test.tsx` (2).
- SF-02 DONE (TDD): `getProductDetailBySlug` tri-state (ready/not-found/
  unavailable); PDP renders an honest load-error panel instead of a false 404.
- SF-03 DONE (TDD): Hero promises render from StoreSettings (delivery notes,
  return window, POD enablement/coverage); unconfirmed payment-method
  enumeration removed from hero. Tests: `tests/components/hero-promises.test.tsx` (5).
- SF-04 DONE (TDD): product QR in `ShareProductButton` (installed `qrcode`
  lib, SVG, public URL only). Tests: `tests/components/share-qr.test.tsx` (2).
- SF-05/06/07/08 DONE (browser QA against local Supabase REST stub + fixture
  data): **30/30 scenarios pass** (see `/tmp/qa2/qa-results.json`, screenshots
  in `.shots/`): no horizontal scroll 320–768px, settings-driven hero copy live,
  variant chips + required-option gate ("Please select a colour…"), colour→
  gallery switching, add-to-cart toast + drawer with item, Escape closes drawer,
  drawer closed on load + no scroll jump, simple-product direct add, missing
  product → 404 UI, search + suggestions, checkout preview, zero console errors,
  45px touch target, reduced-motion honoured, `nx-float-drift` hero motion live,
  mobile bottom nav @320, QR panel live.
- Full suite: 295/295 tests green (31 files) mid-cycle; final pipeline runs at
  SF-09. Payment-method copy ("USSD" etc.) audited: matches configured Paystack
  channel list in `src/lib/paystack.ts` (card/bank/ussd/bank_transfer) — kept.

## Pre-order integration — PDP display complete (2026-12-12)

- Data layer: migration 014 (proposed, NOT applied), contract+support libs, dynamic select ladder, fail-closed mapper. 62/62 unit tests incl. contract (12) + fallback/variants.
- Display layer DONE (26/26: tests/components/preorder-display 9, tests/unit/preorder-cart 5, preorder-contract 12):
  - ProductCard PRE-ORDER badge (never "Out of stock" for valid pre-order), blocked → no advertising.
  - AddToCartButton: pre-order ignores stock (20-cap), keeps variant-required gate, blocked → "Pre-Order is not available" control.
  - cart-utils: pre-order lines survive stock 0, blocked lines removed, lineAvailableStock=20 cap for pre-order.
  - catalog-helpers productHasStock: pre-order = !blocked.
  - ProductPurchasePanel: PRE-ORDER banner (Ships from Overseas + Delivery Estimate days + dynamic date range "(estimate, not a guaranteed date)" + admin message/fallback), "Available for Pre-Order" availability, "Pre-Order Now" CTA, local-delivery speed card + DeliveryEstimator hidden for pre-order (never advertise overseas as local).
  - Test-mock lessons: fallback mock routes probe selects (fulfilment_type/pre_order_enabled) off-queue; jsdom panel tests need next/navigation mock + WishlistButton/QuickViewModal mocks.
- NEXT: checkout ack checkbox (CheckoutForm) + /api/orders/create server-side ack validation + p_pre_order RPC payload (5-arg only when schema supported; fail-closed reject pre-order lines on legacy schema), verify/webhook post-payment transition to pre_order_confirmed, then Part 3 (timeline/tracking/notifications/FAQ) + QA.

## Pre-order integration COMPLETE (2026-12-12)

- Checkout (Part 2.4): validatePreOrderCheckout gate (9 tests) + /api/orders/create server gate (fulfilment truth → ack validation 42023/400/503 → p_pre_order only when schema live & pre-order lines exist) + validateOrderLines stock exemption + CheckoutForm per-item ack checkboxes block submit. 3 route tests.
- Payment (Part 2.5): markPreOrderItemsConfirmed(ByReference) in preorder-support (5 tests), wired into verify + paystack webhook + balance routes AFTER finalize only; api-routes test asserts webhook triggers it.
- Cart display (2.3): CartItem pre-order chip + FulfilmentNotice mixed-cart notice in drawer + CartExperience (4 tests).
- Part 3: trackingDisplayFor/buildFulfilmentTimeline (7 tests, verbatim fallback, supplier vs Speedaf split, real-URLs-only); FulfilmentTimeline/TrackingPanel/NotificationLog components (7 tests); OrderDetail explicit-column select (admin_note exposure removed) + panels; OrderHistory pre-order chips; /pre-order FAQ page; CSS layer.
- Pipeline GREEN: format→build→format:check→lint→typecheck→test = 357/357 in 38 files (baseline 295 + 62 pre-order).
- QA: browser automation UNAVAILABLE (Playwright CDN + apt + electron downloads all blocked) → SSR QA via rebuilt /tmp/qa2/supabase-stub.mjs + qa-ssr.mjs across 3 scenarios: legacy 8/8, pre-order 14/14, global-off fail-closed 6/6 (28 checks). Interactive flows covered by vitest component suite.
- Migration 014 = PROPOSED, NOT APPLIED (user applies by hand). Includes provisional per-item tracking columns (supplier__/local__/tracking_updated_at) for Admin reconciliation.

## NEZUKO Master Upgrade (2026-12-12) — START

- PR #23 (pre-order) MERGED by owner; branch rebased onto squashed main (ae016c9), tree identical.
- Part 1 audit done: docs/nezuko-upgrade-audit.md. Baseline 357/357.
- Waves: (1) catalogue search svc + product context + multi-recs + pre-order knowledge; (2) cart tools (server-validated, confirm-gated, checkout/payment hard-block); (3) product-page assistant UI (quick questions, chips); (4) onboarding/call/voice verify+fix; (5) Nezuko settings + scheduling (015 PROPOSED) + outgoing-call interface (provider requirement documented, never faked); (6) security + mobile pass + report.

## NEZUKO Master Upgrade — COMPLETE (2026-12-12)
- 5 commits b2268a9/4794f77/64124aa/bbccebb/f4286e9 pushed to arena/86111e79-dropshipping-storefront.
- PR #24 OPEN (not auto-merged, per constraint). Pipeline ALL green: format:check, lint, typecheck, build, tests 391/391 in 43 files (34 new).
- Shipped: searchCatalog (Part 4), product-context + modes (2/6/15), cart tools + checkout hard-block (7), panel product mode/confirm/show-more (2.2/5), schedules 015 PROPOSED + settings area + cron runner (12), telephony requirements doc (13: interface only, never faked), audit doc.
- Gaps (honest): 015 not applied (user-side); outgoing calls need provider config; no browser-interactive tests in sandbox; live smoke used demo mode (search/checkout-block/cart flows verified).

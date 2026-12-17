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

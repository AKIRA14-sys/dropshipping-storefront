# NEXTVO Storefront Upgrade — Implementation Plan (Phase 3)

Source: `docs/storefront-comprehensive-audit.md` (defects D1–D4 + verification work).
Method: TDD (`sp-test-driven-development`) — failing test first, minimal fix, focused
run, full suite, refactor. Ledger: `tasks/storefront-todo.md` / `storefront-progress.md`.

## Task graph

| ID | Task | Files | Depends on | Acceptance criteria | Tests |
|----|------|-------|-----------|---------------------|-------|
| SF-01 | Variant-query fallback ladder + `variants_unverified` purchase safety | `src/lib/products.ts`, `src/lib/product-mapper.ts`, `src/types/products.ts`, `src/components/products/AddToCartButton.tsx`, `ProductPurchasePanel.tsx` | — | (a) `product_variants` embed failure no longer 404s/vanishes products; (b) products with verified variant data behave exactly as today; (c) unverified variant data blocks purchase with a clear message and logs the error; (d) `product_variant_options` fallback retained | unit: fallback ladder per failure mode; unverified gating |
| SF-02 | PDP DB-error ≠ 404 | `src/app/products/[slug]/page.tsx`, `src/lib/products.ts` | — | DB error renders 500 with actionable message; genuine missing product still 404; happy path unchanged | unit/component: tri-state `getProductBySlug` |
| SF-03 | Settings-driven hero promises | `src/components/home/Hero.tsx` | — | Delivery/returns/POD copy comes from `StoreSettings` (cutoff hour, notes, return window, `podEnabled`/`podCoverage`); no hardcoded operational promise remains | component: render with differing settings → copy follows |
| SF-04 | Product QR in share bar | `src/components/products/ShareProductButton.tsx` | — | QR encodes the public canonical product URL only; no private data; accessible label; uses installed `qrcode` lib | component: QR payload = canonical URL; copy/whatsapp still work |
| SF-05 | Mobile + drawer + PDP browser verification (320/360/375/390/412/768/desktop) | — (evidence) | SF-01..04 | No horizontal overflow; touch targets ≥44px where actionable; drawer safe-area + closed-by-default; screenshots captured | browser QA harness (existing /tmp/pw recipe) |
| SF-06 | Search/discovery spot verification | `src/app/api/search/suggestions` | — | Suggestions = active products only; keyboard nav works; empty/loading/error states render | existing + spot browser check |
| SF-07 | Motion + reduced-motion re-verification | — (evidence) | — | Float effects visible on hero only; catalogue cards clean; reduced-motion honoured | existing `motion-system.test.ts` + browser screenshots |
| SF-08 | A11y/SEO spot fixes (only confirmed defects) | as needed | SF-05 | No confirmed a11y/SEO defect left unfixed; no regressions | targeted tests if code changed |
| SF-09 | Full pipeline + regression scenarios | — | all | format:check, lint, typecheck, test, build all green with captured output | full suite |
| SF-10 | Commits + PR + final report | — | SF-09 | Logical commits on session branch; PR with summary/fixes/tests/build/limitations | — |

## Out of scope (recorded, not abandoned)

- Applying migration 013 (owner action) — documented status only.
- Admin write-side product-sync repair (external repo; read-side audited safe).
- Raising the 5,000-item catalogue cap (needs DB load testing — owner decision).
- New dependencies (none needed), design theme changes, architecture rewrites.

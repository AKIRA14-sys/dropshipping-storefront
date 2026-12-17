# Storefront Task Ledger (Phase 3)

Statuses: TODO / IN-PROGRESS / DONE / BLOCKED.

| ID | Task | Files | Depends | Status | Outcome |
|----|------|-------|---------|--------|---------|
| SF-01 | Variant-query fallback ladder + unverified purchase safety | `src/lib/products.ts`, `product-mapper.ts`, `types/product.ts`, `AddToCartButton.tsx`, `ProductPurchasePanel.tsx` | — | DONE | Ladder + purchase gating + 12 new tests; gate verified in browser (S11) |
| SF-02 | PDP DB-error ≠ 404 | `src/app/products/[slug]/page.tsx`, `src/lib/products.ts` | — | DONE | Tri-state `getProductDetailBySlug` + honest load-error panel; 404 state verified (S17) |
| SF-03 | Settings-driven hero promises | `src/components/home/Hero.tsx`, `src/app/page.tsx` | — | DONE | 5 tests; copy verified live from fixture settings (S7–S9) |
| SF-04 | Product QR in share bar | `src/components/products/ShareProductButton.tsx` | — | DONE | 2 tests; QR panel verified live (S25) |
| SF-05 | Mobile/drawer/PDP browser verification | evidence in `.shots/`, `/tmp/qa2/qa-results.json` | SF-01..04 | DONE | 30/30 scenarios at 320–1440px |
| SF-06 | Search/discovery verification | suggestions route + browser | — | DONE | S18/S18b pass |
| SF-07 | Motion + reduced-motion verification | evidence | — | DONE | S22/S26 pass — `nx-float-drift` live, reduced-motion clean |
| SF-08 | A11y/SEO spot checks (confirmed defects only) | — | SF-05 | DONE | 45px touch target (S21); site-wide `noindex` confirmed (owner gate); no confirmed defect left |
| SF-09 | Full pipeline + regression scenarios | — | all | DONE | format:check / lint / typecheck / 295+ tests / build green (captured in report) |
| SF-10 | Commits + PR + final report | — | SF-09 | DONE | Commits on session branch; PR opened; report delivered |

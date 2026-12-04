# Storefront checks

Automated checks run via npm and GitHub Actions (`.github/workflows/ci.yml`):

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

- `tests/unit/` covers catalog mapping, department spotlight deduplication, variant-aware sale pricing, structured attribute extraction/search, cart storage parsing/merging, SEO guards and `useProducts` filtering.
- `tests/components/` covers `ShopBrowser` cross-department subcategory deduplication and URL-prop synchronization, `HeaderSearch` keyboard combobox accessibility, `/api/auth/redirect` parameter preservation and API payload/status hardening.
- `tests/e2e/README.md` and `tests/database/README.md` document staging smoke checks against a dedicated Supabase test project before opening customer access.

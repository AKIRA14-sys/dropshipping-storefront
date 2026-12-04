# Component tests

Run `npm test` (or `npm run test:watch` during development) to execute the Vitest + React Testing Library suite in `tests/components/`:

- `shop-browser.test.tsx`: verifies cross-department subcategory deduplication (`sportswear`), absence of `[object Object]` or prose filter facets, and reactive filtering when `initialSubcategory` or `initialQuery` props update on client navigation.
- `header-search.test.tsx`: verifies `role="combobox"` keyboard navigation (`ArrowDown`, `Enter`, `Escape`) and `aria-selected` state on typeahead suggestions.
- `api-routes.test.ts`: verifies `/api/auth/redirect` recovery parameter forwarding and open-redirect protection, `/api/catalog/verify` payload byte limits without `Content-Length`, and `410 Gone` responses on closed order routes.

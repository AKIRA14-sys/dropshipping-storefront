# Catalog admin ops & product-sync verification

Supporting document for the Stage 2 product-synchronisation audit. Everything here is
**read-only guidance** — the SQL below contains `select` statements only. Run them in the
Supabase SQL editor (or `psql`) against the production project, review the results, and
share them back before any data change is considered.

Never paste service-role keys into this file, the repo, or anywhere public.

## Part 1 — Read-only verification queries (Phase 0)

### 1. Category slugs that would break storefront display

The storefront normalizes category slugs to kebab-case (`home-living`). This lists any
slug that is not already in that form so the data can be reviewed (the storefront now
recovers most of these automatically, but the source data should still be clean):

```sql
select id, slug, name, active
from public.categories
where slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
order by slug;
```

### 2. Active products hidden by an inactive category

These products exist and are `active = true`, but are hidden from every storefront
listing because their category is inactive (documented behaviour — deactivating a
category hides all of its products):

```sql
select p.id, p.slug, p.name, c.slug as category_slug
from public.products p
join public.categories c on c.id = p.category_id
where p.active = true
  and c.active = false
order by c.slug, p.slug;
```

### 3. Catalogue size versus the 5,000-item render cap

Full-catalogue views (shop, search, category pages) render at most 5,000 products.
If this returns 5,000 or more, older products are being omitted:

```sql
select count(*) as active_products from public.products where active = true;
```

### 4. Offers visibility

The offers page lists a product only when `compare_at_price_ngn` is set and is higher
than the current price. This shows sale-priced rows that would never appear there:

```sql
select id, slug, name, price_ngn, compare_at_price_ngn
from public.products
where active = true
  and (compare_at_price_ngn is null or compare_at_price_ngn <= price_ngn)
  and attributes ? 'sale'
order by slug;
```

(The `attributes ? 'sale'` clause is only a heuristic; adjust to how the admin marks
discounts, or delete the clause to list every product without a valid compare-at price.)

### 5. New-arrivals flag

Products only appear in New arrivals when `is_new_arrival` is set. Recently published
products missing the flag:

```sql
select id, slug, name, created_at
from public.products
where active = true
  and is_new_arrival = false
  and created_at > now() - interval '30 days'
order by created_at desc;
```

### 6. Subcategory slug hygiene (optional)

```sql
select id, slug, name, active
from public.subcategories
where slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
order by slug;
```

## Part 2 — Admin publishing rules (operational)

1. **Category slugs must be kebab-case** (`beauty`, `home-living`, `phones-mobile-devices`).
   The database no longer enforces this (the old `categories_slug_check` constraint was
   dropped in migrations 005 and 007), so the admin must. The storefront now normalizes
   imperfect slugs for display, but clean data avoids surprise URL changes.
2. **A product is visible when** it is `active`, its category is `active`, and it has a
   valid `slug`/`name`. Everything else (images, variants, descriptions, brands) is
   optional and degrades gracefully.
3. **Deactivating a category hides every product inside it** on the whole storefront.
   To hide just one product, set `products.active = false` instead.
4. **New arrivals is flag-driven**: `is_new_arrival = true` is required; publishing a
   product does not set it automatically.
5. **Offers require `compare_at_price_ngn > price_ngn`** (the database also rejects
   `compare_at_price_ngn < price_ngn`). Variant-level discounts alone do not appear on
   the offers page.
6. **Writes must use the service role.** The storefront migrations grant only `select`
   to `anon`/`authenticated` on catalog tables — there are no INSERT/UPDATE policies.
   The admin backend must write with `SUPABASE_SERVICE_ROLE_KEY` (server-side only).
7. **Image URLs should be permanent public URLs** from the `product-images` bucket
   (migration 003). Expired signed URLs break product images.

## Part 3 — What the storefront now logs

After the Stage 2 fix, every silent failure mode produces a server log line (`vercel log`
or the Next.js server console):

| Log line                                                                                                                                                                                                                                                                                                                                       | Meaning                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[catalog] product <id> (<slug>) hidden: <reason>`                                                                                                                                                                                                                                                                                             | One product row dropped: `category relation missing`, `category is inactive`, `product slug or name is invalid`, or `category slug cannot be normalized`. |
| `[catalog] <n> product row(s) hidden because they failed validation`                                                                                                                                                                                                                                                                           | Batch summary of dropped rows per query.                                                                                                                  |
| `[catalog] category slug "<x>" normalized to "<y>" ...`                                                                                                                                                                                                                                                                                        | A category slug needed normalization (once per slug).                                                                                                     |
| `[catalog] catalog reached the 5000-item cap; ...`                                                                                                                                                                                                                                                                                             | Catalogue exceeds the render cap.                                                                                                                         |
| `Live catalog query failed <code>`, `Featured products query failed <code>`, `New arrivals query failed <code>`, `Offer products query failed <code>`, `Related products query failed <code>`, `Best sellers query failed <code>`, `Promotions query failed <code>`, `Product search query failed <code>`, `Live category query failed <code>` | A Supabase query failed; the storefront now surfaces `unavailable` states instead of empty lists where possible.                                          |

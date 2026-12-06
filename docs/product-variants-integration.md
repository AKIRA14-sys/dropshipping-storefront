# Product Variants — Database Contract for NEXTVO Admin

Audience: engineers building `AKIRA14-sys/nextvo-admin`.
Scope: how product variations are stored, written and read. Everything below is
implemented in the storefront and migrated by SQL, so the Admin must match it
rather than invent a parallel structure.

---

## 1. The model in one paragraph

A product owns **option groups** (Colour, Size, Storage…). Each group has an
ordered list of values. Every **purchasable combination** is a row in
`product_variants`, whose `options` JSONB maps _canonical option keys_ to the
chosen value, and which carries its own SKU, stock and optional price override.
An order line stores the `variant_id` it was bought as, plus a frozen copy of the
label, SKU and option values so history survives later edits.

```
products
  └─ product_variant_options   (the columns: colour, size)
  └─ product_variants          (the cells: Black/42 with SKU + stock + price)
        └─ order_items.variant_id
              └─ order_item_variant_details (view)
```

---

## 2. Tables

### 2.1 `product_variant_options` (new — migration 012)

Defines the selector, its order and its labels.

| Column                      | Type          | Notes                                                                            |
| :-------------------------- | :------------ | :------------------------------------------------------------------------------- |
| `id`                        | `uuid`        | PK, `gen_random_uuid()`                                                          |
| `product_id`                | `uuid`        | FK → `products(id)` `on delete cascade`                                          |
| `option_key`                | `text`        | **Canonical, lowercase.** Must equal the key used in `product_variants.options`. |
| `option_label`              | `text`        | Display label, e.g. `Colour`                                                     |
| `display_as`                | `text`        | `'text'` \| `'swatch'` — swatch renders colour chips                             |
| `display_order`             | `integer`     | Selector order, ascending                                                        |
| `option_values`             | `jsonb`       | Ordered array, e.g. `["Black","White"]`; must be a JSON array                    |
| `is_required`               | `boolean`     | Default `true`                                                                   |
| `active`                    | `boolean`     | Default `true`                                                                   |
| `created_at` / `updated_at` | `timestamptz` | `updated_at` maintained by trigger                                               |

Constraints: `unique (product_id, option_key)`. Index on
`(product_id, display_order)`.

**Why a table when the options already live in JSONB?** JSONB object keys have no
defined order, so the selector would shuffle between renders. This table is the
only thing that says "Colour comes first, then Size", and the only place a value
can exist _before_ stock is assigned to any combination.

### 2.2 `product_variants` (existing — migration 005, hardened in 012)

| Column                      | Type            | Notes                                                           |
| :-------------------------- | :-------------- | :-------------------------------------------------------------- |
| `id`                        | `uuid`          | PK                                                              |
| `product_id`                | `uuid`          | FK → `products(id)` `on delete cascade`                         |
| `sku`                       | `text`          | `unique`, must be non-blank when present                        |
| `label`                     | `text`          | Admin display name, e.g. `Black / 42`                           |
| `options`                   | `jsonb`         | `{ "colour": "Black", "size": "42" }`                           |
| `price_ngn`                 | `numeric(12,2)` | **Absolute override**, not a delta. `null` = use product price. |
| `stock_quantity`            | `integer`       | `>= 0`                                                          |
| `active`                    | `boolean`       | `false` = hidden and unpurchasable                              |
| `created_at` / `updated_at` | `timestamptz`   |                                                                 |

Added in 012:

- `unique (product_id, options)` — one row per combination. jsonb compares by
  structure, so key order does not matter.
- `check (sku is null or length(btrim(sku)) > 0)`.

### 2.3 `order_items` (existing — updated by 009)

Variant columns already present; the Admin must read them, not recompute them.

| Column                              | Notes                                            |
| :---------------------------------- | :----------------------------------------------- |
| `variant_id`                        | FK → `product_variants(id)` `on delete set null` |
| `variant_label`                     | Frozen text at purchase time, e.g. `Black · 42`  |
| `sku`                               | Frozen SKU at purchase time                      |
| `product_name`                      | Frozen product name                              |
| `unit_price_ngn` / `line_total_ngn` | Price actually charged                           |

**Never resolve an order's variation by joining `product_variants.options`
alone** — a variant can be edited or deleted after the sale. Use
`order_items.variant_label` / `sku` for display, and the view below for detail.

### 2.4 `order_item_variant_details` (view — migration 012)

```sql
order_item_variant_details(
  order_item_id, order_id, product_id, product_name,
  variant_id, variant_options, variant_label, sku,
  quantity, unit_price_ngn, line_total_ngn
)
```

`variant_options` is the live JSONB, `variant_label`/`sku` prefer the frozen
order value and fall back to the current variant. Granted to `service_role` only.

---

## 3. Option keys — the rule that matters most

The storefront normalises keys before comparison:

| Written as                             | Canonical                    |
| :------------------------------------- | :--------------------------- |
| `color`, `colors`, `colours`, `Colour` | `colour`                     |
| `sizes`, `Size`                        | `size`                       |
| `capacity`, `memory`, `Storage`        | `storage`                    |
| `Model`, `style`, `material`           | `model`, `style`, `material` |

**The Admin must write `option_key` in lowercase canonical form, and must use the
same string as the key inside `product_variants.options`.**
`{ "colour": "Black" }` is correct. `{ "Colour": "Black" }` happens to work
(normalised on read) but is stored inconsistently, and `{ "colur": "Black" }` will
never match the group and the value becomes unselectable.

Prefer the canonical set for standard choices; custom keys are allowed and are
title-cased for display, e.g. `pack_size` → `Pack Size`.

---

## 4. Row Level Security

| Table                        | `anon` / `authenticated`                              | `service_role` |
| :--------------------------- | :---------------------------------------------------- | :------------- |
| `products`, `product_images` | `select` where `active`                               | all            |
| `product_variants`           | `select` where `active` **and** parent product active | all            |
| `product_variant_options`    | `select` where `active` **and** parent product active | all            |
| `order_items`, `orders`      | **no access**                                         | all            |
| `order_item_variant_details` | **no access**                                         | `select`       |

Consequences for the Admin:

- The Admin **must** use the service-role key server-side. It cannot write
  variants with the anon key — write grants were revoked on purpose.
- Never ship the service-role key to a browser. Proxy through Admin server
  routes.
- There is no `is_admin` role in the database. Authorisation is "this request
  came from a trusted server", exactly like the storefront's own checkout.

---

## 5. Worked examples

### 5.1 Sneakers — colour + size

```sql
-- groups
insert into product_variant_options
  (product_id, option_key, option_label, display_as, display_order, option_values)
values
  ('<sneaker-id>', 'colour', 'Colour', 'swatch', 0, '["Black","White","Brown"]'),
  ('<sneaker-id>', 'size',   'Size',   'text',   1, '["39","40","41","42","43"]');

-- combinations
insert into product_variants (product_id, sku, label, options, stock_quantity)
values
  ('<sneaker-id>', 'SNK-BLK-42', 'Black / 42',
   '{"colour":"Black","size":"42"}', 8),
  ('<sneaker-id>', 'SNK-WHT-42', 'White / 42',
   '{"colour":"White","size":"42"}', 0);   -- shown, struck through, not buyable
```

### 5.2 Phone — storage + colour, with a price override

```sql
insert into product_variant_options
  (product_id, option_key, option_label, display_as, display_order, option_values)
values
  ('<phone-id>', 'storage', 'Storage', 'text',   0, '["64GB","128GB","256GB"]'),
  ('<phone-id>', 'colour',  'Colour',  'swatch', 1, '["Black","Silver","Blue"]');

insert into product_variants (product_id, sku, label, options, price_ngn, stock_quantity)
values
  ('<phone-id>', 'PHN-128-BLK', '128GB / Black',
   '{"storage":"128GB","colour":"Black"}', 285000, 5);
```

### 5.3 Product with no variations

Write no rows at all. The product page then shows no selector and uses
`products.price_ngn` / `products.stock_quantity`. Do **not** create a single
`{}` variant just to fill the table — the storefront would demand a choice that
means nothing.

---

## 6. Required Admin operations

| #   | Operation                      | Implementation                                                                                            |
| :-- | :----------------------------- | :-------------------------------------------------------------------------------------------------------- |
| 1   | Open a product                 | `select * from products where id = ?`                                                                     |
| 2   | Enable/disable variations      | insert/delete `product_variant_options`; setting `active=false` on all is _not_ the same as removing them |
| 3   | Add colours                    | `insert into product_variant_options (option_key='colour', display_as='swatch', option_values=[…])`       |
| 4   | Add sizes                      | `option_key='size'`, `display_as='text'`                                                                  |
| 5   | Add custom options             | any lowercase key; label is what shoppers see                                                             |
| 6   | Create combinations            | one `product_variants` row per valid combination with all required keys present                           |
| 7   | Set SKU                        | `sku` (unique; blank rejected)                                                                            |
| 8   | Set stock                      | `stock_quantity` (non-negative)                                                                           |
| 9   | Set additional prices          | `price_ngn` — **absolute**, `null` inherits product price                                                 |
| 10  | Disable a combination          | `active = false` (keeps history and order references intact)                                              |
| 11  | View chosen variants in orders | read `order_items.variant_label`, `sku`, and `order_item_variant_details.variant_options`                 |

### Generating combinations

When an admin saves groups, build the cartesian product of their
`option_values`, then insert only the combinations that do not already exist.
Match on the canonicalised `options` object. Never delete existing variants
automatically — rows already referenced by `order_items` must survive, so
deactivate them instead.

Deleting a variant sets `order_items.variant_id` to `null` (`on delete set
null`); the frozen `variant_label`/`sku` keep the order legible. `active=false`
is still the better choice.

---

## 7. Reading the storefront side

The storefront embeds options directly:

```ts
products.select(`
  ...,
  product_variants(id,label,sku,options,price_ngn,stock_quantity,active),
  product_variant_options(option_key,option_label,display_as,display_order,is_required,option_values,active)
`);
```

It tolerates migration 012 being absent: the embed is dropped and retried
automatically, in which case the selector falls back to insertion order from the
variant JSONB. **Apply migration 012 so ordering and swatch rendering are
authoritative.**

There is also an RPC if you only want the ordered groups for one product:

```sql
select public.get_product_variant_options('<product-id>'::uuid);
```

It returns the definitions merged with every value that appears on an active
variant, so a value can never be configured-but-invisible.

---

## 8. What the storefront enforces (so Admin does not have to)

Applied on the product page, quick view, cart and again on the server:

1. A product with any active variant refuses to enter the cart with no variant.
2. The variant must belong to that product and be `active`.
3. `stock_quantity` must cover the requested quantity; stock is re-read from the
   database at order time, never trusted from the client.
4. Price always comes from the database (`price_ngn` override, else product
   price). A tampered client price is ignored.
5. Duplicate `(product, variant)` lines in one order are rejected by SQL.
6. Stock is deducted only on payment confirmation, guarded so a retried webhook
   cannot deduct twice, and floored at zero.

Consequently the Admin may create draft variants freely: an inactive or
zero-stock row is visible but not purchasable, which is the intended way to
stage new options.

---

## 9. Migration checklist

1. Apply `supabase/migrations/012_product_variant_options.sql` (after 011).
2. Confirm: `select * from product_variant_options limit 1;` returns rows
   without error.
3. Confirm RLS: from the anon key, `select * from product_variant_options`
   returns **only** rows for active products.
4. Existing products keep working with no rows in the new table — verify one
   product page renders and one variant product still sells.

No data is rewritten by the migration. It only adds a table, an index, two
constraints, a function, a view and grants.

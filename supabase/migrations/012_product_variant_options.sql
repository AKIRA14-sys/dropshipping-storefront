-- 012_product_variant_options.sql
--
-- Adds an explicit, ordered definition of the option groups a product exposes
-- (e.g. "Colour" before "Size"), so the storefront renders options in the order
-- an administrator intended instead of whatever order the JSONB keys happen to
-- come back in.
--
-- Nothing existing is rewritten. `product_variants` remains the source of truth
-- for combinations, SKU, stock and price overrides; this table only describes
-- the columns above them.
--
-- Idempotent: safe to re-run.

begin;

-- ---------------------------------------------------------------------------
-- 1. Option groups (the "columns" of the variant matrix)
-- ---------------------------------------------------------------------------
create table if not exists public.product_variant_options (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  -- Canonical lowercase key. This is the exact key used inside
  -- product_variants.options, so "colour" must match here.
  option_key text not null check (length(btrim(option_key)) between 1 and 40),
  -- What the shopper sees, e.g. "Colour".
  option_label text not null check (length(btrim(option_label)) between 1 and 60),
  -- Render as colour swatches rather than text chips.
  display_as text not null default 'text' check (display_as in ('text', 'swatch')),
  -- Position in the selector. Lower first.
  display_order integer not null default 0,
  -- Ordered list of selectable values, e.g. ["Black","White"]. Kept here so a
  -- value can exist before stock is assigned to any combination of it.
  option_values jsonb not null default '[]'::jsonb check (jsonb_typeof(option_values) = 'array'),
  -- When true the selector refuses to add to cart until this is answered.
  is_required boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One definition per key per product.
  unique (product_id, option_key)
);

create index if not exists product_variant_options_product_idx
  on public.product_variant_options (product_id, display_order);

drop trigger if exists product_variant_options_updated_at on public.product_variant_options;
create trigger product_variant_options_updated_at
  before update on public.product_variant_options
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Guard rails on product_variants
-- ---------------------------------------------------------------------------
-- These are additive: they only reject rows that could never be purchased or
-- would silently break the selector. Existing valid rows are untouched.

-- A duplicate combination would make "which one did the customer pick?"
-- ambiguous, so reject it at the database level.
-- jsonb compares by structure (key order is normalised), so a plain btree
-- unique index is both correct and IMMUTABLE — an md5(options::text)
-- expression index would be rejected because the jsonb -> text cast is not
-- immutable.
create unique index if not exists product_variants_combo_uidx
  on public.product_variants (product_id, options);

-- SKU must be a real, non-empty string when present (the column is already
-- unique, which is what the Admin relies on).
alter table public.product_variants
  drop constraint if exists product_variants_sku_not_blank;
alter table public.product_variants
  add constraint product_variants_sku_not_blank
  check (sku is null or length(btrim(sku)) > 0);

-- ---------------------------------------------------------------------------
-- 3. Row Level Security
-- ---------------------------------------------------------------------------
-- The storefront needs read access to active option definitions only.
-- Writes are server-side (service_role) — the Admin dashboard never writes
-- through the anon key.
alter table public.product_variant_options enable row level security;

drop policy if exists "Anyone can read active variant options" on public.product_variant_options;
create policy "Anyone can read active variant options" on public.product_variant_options
  for select to anon, authenticated
  using (
    active = true
    and exists (
      select 1 from public.products p
      where p.id = product_id and p.active = true
    )
  );

-- Skip the policy entirely for the service role: it must manage drafts and
-- inactive rows too.
drop policy if exists "Service role manages variant options" on public.product_variant_options;
create policy "Service role manages variant options" on public.product_variant_options
  for all to service_role
  using (true)
  with check (true);

revoke all on public.product_variant_options from anon, authenticated;
grant select on public.product_variant_options to anon, authenticated;
grant all on public.product_variant_options to service_role;

-- Explicitly ensure the variant table keeps its public read but no public write.
revoke insert, update, delete on public.product_variants from anon, authenticated;
grant select on public.product_variants to anon, authenticated;
grant all on public.product_variants to service_role;

-- ---------------------------------------------------------------------------
-- 4. Read helper for the storefront
-- ---------------------------------------------------------------------------
-- Returns the ordered option definitions for one product, with every value that
-- actually appears on an active variant merged in. This means an administrator
-- does not have to keep option_values perfectly in sync with the combinations —
-- the UI never loses a selectable value.
create or replace function public.get_product_variant_options(p_product_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with defined as (
    select
      o.option_key,
      o.option_label,
      o.display_as,
      o.display_order,
      o.is_required,
      coalesce(o.option_values, '[]'::jsonb) as option_values
    from public.product_variant_options o
    where o.product_id = p_product_id
      and o.active = true
  ),
  observed as (
    select
      lower(btrim(kv.key)) as option_key,
      jsonb_agg(distinct btrim(kv.value)) as option_values
    from public.product_variants pv
    cross join lateral jsonb_each_text(pv.options) as kv(key, value)
    where pv.product_id = p_product_id
      and pv.active = true
      and length(btrim(kv.value)) > 0
    group by lower(btrim(kv.key))
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'option_key', coalesce(d.option_key, o.option_key),
        'option_label', coalesce(d.option_label, initcap(coalesce(d.option_key, o.option_key))),
        'display_as', coalesce(d.display_as, 'text'),
        'display_order', coalesce(d.display_order, 999),
        'is_required', coalesce(d.is_required, true),
        -- Configured values first, then any value only seen on a variant.
        -- Grouping by value keeps one entry per value even when both sources
        -- contain it, and min(ord) decides which one wins its position.
        'option_values', coalesce((
          select jsonb_agg(v order by ord)
          from (
            select v, min(ord) as ord
            from (
              select value as v, row_number() over () as ord
              from jsonb_array_elements_text(coalesce(d.option_values, '[]'::jsonb))
              union all
              select value as v, 1000 + row_number() over ()
              from jsonb_array_elements_text(coalesce(o.option_values, '[]'::jsonb))
            ) raw
            group by v
          ) ordered
        ), '[]'::jsonb)
      )
      order by coalesce(d.display_order, 999), coalesce(d.option_key, o.option_key)
    ),
    '[]'::jsonb
  )
  from defined d
  full outer join observed o on o.option_key = d.option_key
  where exists (
    select 1 from public.products p
    where p.id = p_product_id and p.active = true
  );
$$;

grant execute on function public.get_product_variant_options(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Order line variant detail, for the Admin dashboard
-- ---------------------------------------------------------------------------
-- order_items already stores variant_id, variant_label and sku. This view adds
-- the resolved option values so Admin can show "Colour: Black / Size: 42"
-- without joining to a product that may since have been edited.
create or replace view public.order_item_variant_details
with (security_invoker = true) as
select
  oi.id as order_item_id,
  oi.order_id,
  oi.product_id,
  oi.product_name,
  oi.variant_id,
  coalesce(pv.options, '{}'::jsonb) as variant_options,
  coalesce(oi.variant_label, pv.label) as variant_label,
  coalesce(oi.sku, pv.sku) as sku,
  oi.quantity,
  oi.unit_price_ngn,
  oi.line_total_ngn
from public.order_items oi
left join public.product_variants pv on pv.id = oi.variant_id;

revoke all on public.order_item_variant_details from anon, authenticated;
grant select on public.order_item_variant_details to service_role;

commit;

-- 016_product_search_coverage.sql
--
-- REVIEW ONLY: this file has not been executed against Supabase.
--
-- Migration 006 made products.search_document a GENERATED column containing
-- only product-owned fields. A generated expression cannot read categories,
-- subcategories or variants, so category/subcategory searches could not cover
-- every published product. Replace that derived column with a trigger-maintained
-- tsvector, backfill it, and recreate the same GIN index. No product name, slug,
-- price, stock, publication flag, supplier field or RLS policy is changed.

begin;

-- A generated column cannot be given a cross-table expression. Drop only that
-- derived column when it is still generated; an already-migrated regular column
-- is left in place so this migration is safe to review/re-run deliberately.
do $migration$
begin
  if exists (
    select 1
    from pg_attribute
    where attrelid = 'public.products'::regclass
      and attname = 'search_document'
      and attgenerated <> ''
  ) then
    alter table public.products drop column search_document;
  end if;
end
$migration$;

alter table public.products add column if not exists search_document tsvector;

-- Build only public, approved search fields. The optional variant-option table
-- is handled dynamically because migration 012 may not be present on older
-- databases. The existing products.search_terms array is the approved alias
-- field; no invented aliases are inserted here.
create or replace function public.build_product_search_document(p_product public.products)
returns tsvector
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  document tsvector := ''::tsvector;
  related tsvector;
  option_document tsvector;
begin
  document :=
    setweight(to_tsvector('simple'::regconfig, coalesce(p_product.name, '')), 'A') ||
    setweight(
      to_tsvector(
        'simple'::regconfig,
        coalesce(replace(replace(p_product.slug, '_', ' '), '-', ' '), '')
      ),
      'A'
    ) ||
    setweight(to_tsvector('simple'::regconfig, coalesce(p_product.brand, '')), 'A') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(array_to_string(p_product.search_terms, ' '), '')), 'A') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(p_product.description, '')), 'B') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(p_product.attributes::text, '')), 'C');

  select setweight(
    to_tsvector(
      'simple'::regconfig,
      concat_ws(' ', c.name, replace(replace(c.slug, '_', ' '), '-', ' '))
    ),
    'B'
  )
  into related
  from public.categories c
  where c.id = p_product.category_id and c.active = true;
  if related is not null then document := document || related; end if;

  select setweight(
    to_tsvector(
      'simple'::regconfig,
      concat_ws(' ', s.name, replace(replace(s.slug, '_', ' '), '-', ' '))
    ),
    'B'
  )
  into related
  from public.subcategories s
  where s.id = p_product.subcategory_id
    and s.category_id = p_product.category_id
    and s.active = true;
  if related is not null then document := document || related; end if;

  select setweight(
    to_tsvector(
      'simple'::regconfig,
      coalesce(string_agg(concat_ws(' ', v.label, v.sku, v.options::text), ' '), '')
    ),
    'C'
  )
  into related
  from public.product_variants v
  where v.product_id = p_product.id and v.active = true;
  if related is not null then document := document || related; end if;

  if to_regclass('public.product_variant_options') is not null then
    execute $query$
      select setweight(
        to_tsvector(
          'simple'::regconfig,
          coalesce(
            string_agg(concat_ws(' ', o.option_key, o.option_label, o.option_values::text), ' '),
            ''
          )
        ),
        'C'
      )
      from public.product_variant_options o
      where o.product_id = $1 and o.active = true
    $query$
    into option_document
    using p_product.id;
    if option_document is not null then document := document || option_document; end if;
  end if;

  return coalesce(document, ''::tsvector);
end;
$function$;

-- Backfill only the derived vector. This does not update names, prices, stock,
-- active/publication state, supplier data, or order records.
update public.products p
set search_document = public.build_product_search_document(p);

-- Products maintain their own vector before insert/update. Related tables
-- refresh affected products after their public search terms change. The refresh
-- function is security invoker so it cannot bypass product RLS/write policies.
create or replace function public.refresh_product_search_document()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $function$
begin
  if tg_table_name = 'products' then
    new.search_document := public.build_product_search_document(new);
    return new;
  end if;

  if tg_table_name = 'categories' then
    if tg_op = 'DELETE' then
      update public.products p
      set search_document = public.build_product_search_document(p)
      where p.category_id = old.id;
      return old;
    end if;
    if tg_op = 'UPDATE' and old.id is distinct from new.id then
      update public.products p
      set search_document = public.build_product_search_document(p)
      where p.category_id = old.id;
    end if;
    update public.products p
    set search_document = public.build_product_search_document(p)
    where p.category_id = new.id;
    return new;
  end if;

  if tg_table_name = 'subcategories' then
    if tg_op = 'DELETE' then
      update public.products p
      set search_document = public.build_product_search_document(p)
      where p.subcategory_id = old.id;
      return old;
    end if;
    if tg_op = 'UPDATE' and old.id is distinct from new.id then
      update public.products p
      set search_document = public.build_product_search_document(p)
      where p.subcategory_id = old.id;
    end if;
    update public.products p
    set search_document = public.build_product_search_document(p)
    where p.subcategory_id = new.id;
    return new;
  end if;

  -- product_variants and product_variant_options both expose product_id.
  if tg_op = 'DELETE' then
    update public.products p
    set search_document = public.build_product_search_document(p)
    where p.id = old.product_id;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.product_id is distinct from new.product_id then
    update public.products p
    set search_document = public.build_product_search_document(p)
    where p.id = old.product_id;
  end if;
  update public.products p
  set search_document = public.build_product_search_document(p)
  where p.id = new.product_id;
  return new;
end;
$function$;

drop trigger if exists products_search_document_refresh on public.products;
create trigger products_search_document_refresh
before insert or update on public.products
for each row execute function public.refresh_product_search_document();

drop trigger if exists categories_search_document_refresh on public.categories;
create trigger categories_search_document_refresh
after insert or update or delete on public.categories
for each row execute function public.refresh_product_search_document();

drop trigger if exists subcategories_search_document_refresh on public.subcategories;
create trigger subcategories_search_document_refresh
after insert or update or delete on public.subcategories
for each row execute function public.refresh_product_search_document();

drop trigger if exists product_variants_search_document_refresh on public.product_variants;
create trigger product_variants_search_document_refresh
after insert or update or delete on public.product_variants
for each row execute function public.refresh_product_search_document();

-- Keep compatibility with databases where migration 012 has not been applied.
do $migration$
begin
  if to_regclass('public.product_variant_options') is not null then
    execute $trigger$
      drop trigger if exists product_variant_options_search_document_refresh
      on public.product_variant_options
    $trigger$;
    execute $trigger$
      create trigger product_variant_options_search_document_refresh
      after insert or update or delete on public.product_variant_options
      for each row execute function public.refresh_product_search_document()
    $trigger$;
  end if;
end
$migration$;

-- Recreate the original index name after replacing the generated column. Other
-- indexes and all publication/RLS policies remain untouched.
create index if not exists products_search_document_idx
  on public.products using gin (search_document);
create index if not exists products_subcategory_search_idx
  on public.products (subcategory_id)
  where active = true and subcategory_id is not null;

-- These functions are trigger helpers, not customer RPCs. The builder is
-- security definer only to read related public search fields; revoke direct
-- customer access and retain service-role trigger administration.
revoke all on function public.build_product_search_document(public.products) from public, anon, authenticated;
revoke all on function public.refresh_product_search_document() from public, anon, authenticated;
grant execute on function public.build_product_search_document(public.products) to service_role;
grant execute on function public.refresh_product_search_document() to service_role;

commit;

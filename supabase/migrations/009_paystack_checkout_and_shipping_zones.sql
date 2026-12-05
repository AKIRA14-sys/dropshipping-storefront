-- Paystack server-verified NGN checkout and state/zone shipping rate calculator.
-- No active shipping prices are seeded here; checkout opens only when active shipping_zones
-- and server-side Paystack/Supabase credentials are configured by the store owner.

begin;

create table if not exists public.shipping_zones (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text not null,
  country_code text not null default 'NG' check (country_code ~ '^[A-Z]{2}$'),
  states text[] not null default '{}'::text[],
  is_fallback boolean not null default false,
  fee_ngn numeric(12,2) not null check (fee_ngn >= 0),
  free_shipping_threshold_ngn numeric(12,2) check (
    free_shipping_threshold_ngn is null or free_shipping_threshold_ngn >= 0
  ),
  estimated_days_min integer check (estimated_days_min is null or estimated_days_min >= 0),
  estimated_days_max integer check (
    estimated_days_max is null or (estimated_days_min is not null and estimated_days_max >= estimated_days_min)
  ),
  delivery_note text not null default '',
  display_order integer not null default 0,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists shipping_zones_active_order_idx
  on public.shipping_zones (country_code, display_order)
  where active = true;

create unique index if not exists shipping_zones_one_active_fallback_per_country
  on public.shipping_zones (country_code)
  where active = true and is_fallback = true;

drop trigger if exists shipping_zones_updated_at on public.shipping_zones;
create trigger shipping_zones_updated_at
before update on public.shipping_zones
for each row execute function public.set_updated_at();

alter table public.shipping_zones enable row level security;
revoke all on public.shipping_zones from public, anon, authenticated;
grant select on public.shipping_zones to anon, authenticated;

drop policy if exists "Anyone can read active shipping zones" on public.shipping_zones;
create policy "Anyone can read active shipping zones"
  on public.shipping_zones
  for select
  to anon, authenticated
  using (active = true);

-- Extend orders and order_items for shipping quotes, variants, and Paystack verification.
alter table public.orders
  add column if not exists subtotal_amount_ngn numeric(12,2) not null default 0 check (subtotal_amount_ngn >= 0),
  add column if not exists shipping_fee_ngn numeric(12,2) not null default 0 check (shipping_fee_ngn >= 0),
  add column if not exists shipping_zone_id uuid references public.shipping_zones(id) on delete set null,
  add column if not exists shipping_zone_name text not null default '',
  add column if not exists delivery_country_code text not null default 'NG' check (delivery_country_code ~ '^[A-Z]{2}$'),
  add column if not exists delivery_postal_code text not null default '',
  add column if not exists payment_provider text not null default 'paystack' check (payment_provider in ('paystack')),
  add column if not exists payment_reference text,
  add column if not exists paystack_access_code text,
  add column if not exists paid_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

create unique index if not exists orders_payment_reference_idx
  on public.orders (payment_reference)
  where payment_reference is not null;

drop trigger if exists orders_updated_at on public.orders;
create trigger orders_updated_at
before update on public.orders
for each row execute function public.set_updated_at();

alter table public.order_items
  add column if not exists variant_id uuid references public.product_variants(id) on delete set null,
  add column if not exists variant_label text,
  add column if not exists sku text;

-- Helper to normalize Nigerian state names consistently across SQL and TypeScript.
create or replace function public.normalize_ng_state(p_state text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  with cleaned as (
    select btrim(
      regexp_replace(
        regexp_replace(lower(btrim(coalesce(p_state, ''))), '\s+state$', ''),
        '[^a-z0-9]+',
        ' ',
        'g'
      )
    ) as val
  )
  select case
    when val in ('fct', 'f c t', 'abuja', 'fct abuja', 'f c t abuja', 'federal capital territory') then 'fct'
    else val
  end
  from cleaned;
$$;
revoke all on function public.normalize_ng_state(text) from public, anon, authenticated;
grant execute on function public.normalize_ng_state(text) to service_role;

-- Server-only order creation RPC: calculates authoritative product & shipping totals in NGN.
create or replace function public.create_checkout_order(
  p_user_id uuid,
  p_customer_email text,
  p_delivery jsonb,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  v_recipient_name text;
  v_phone text;
  v_address text;
  v_city text;
  v_state text;
  v_postal_code text;
  v_country_code text;
  v_note text;
  v_normalized_state text;
  v_zone public.shipping_zones%rowtype;
  v_item_count integer;
  v_subtotal numeric(12,2);
  v_shipping_fee numeric(12,2);
  v_total numeric(12,2);
  v_order_id uuid;
  v_tracking_code text;
  v_payment_reference text;
begin
  if p_user_id is null then
    raise exception 'Authentication is required to create an order.' using errcode = '42501';
  end if;

  if length(btrim(coalesce(p_customer_email, ''))) not between 5 and 254
    or position('@' in coalesce(p_customer_email, '')) < 2 then
    raise exception 'A valid account email is required.' using errcode = '22023';
  end if;

  if p_delivery is null or jsonb_typeof(p_delivery) <> 'object' then
    raise exception 'Delivery details are required.' using errcode = '22023';
  end if;

  v_recipient_name := btrim(coalesce(p_delivery->>'recipientName', ''));
  v_phone := btrim(coalesce(p_delivery->>'phone', ''));
  v_address := btrim(coalesce(p_delivery->>'addressLine1', ''));
  if length(btrim(coalesce(p_delivery->>'addressLine2', ''))) > 0 then
    v_address := v_address || ', ' || btrim(p_delivery->>'addressLine2');
  end if;
  v_city := btrim(coalesce(p_delivery->>'city', ''));
  v_state := btrim(coalesce(p_delivery->>'stateRegion', ''));
  v_postal_code := btrim(coalesce(p_delivery->>'postalCode', ''));
  v_country_code := upper(btrim(coalesce(p_delivery->>'countryCode', 'NG')));
  v_note := btrim(coalesce(p_delivery->>'deliveryNote', ''));

  if v_country_code <> 'NG' then
    raise exception 'Checkout delivery is currently available within Nigeria (NG) only.' using errcode = '22023';
  end if;

  if length(v_recipient_name) not between 2 and 100
    or length(v_phone) not between 5 and 30
    or length(v_address) not between 5 and 505
    or length(v_city) not between 1 and 100
    or length(v_state) not between 2 and 100
    or length(v_postal_code) > 20
    or length(v_note) > 500 then
    raise exception 'Please check your delivery address fields and try again.' using errcode = '22023';
  end if;

  v_normalized_state := public.normalize_ng_state(v_state);

  select z.*
  into v_zone
  from public.shipping_zones z
  where z.active = true
    and z.country_code = 'NG'
    and (
      exists (
        select 1
        from unnest(z.states) as s(state_name)
        where public.normalize_ng_state(s.state_name) = v_normalized_state
      )
      or z.is_fallback = true
    )
  order by z.is_fallback asc, z.display_order asc, z.created_at asc
  limit 1;

  if not found then
    raise exception 'Delivery is not yet configured for the selected state.' using errcode = '22023';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Your cart contents are invalid.' using errcode = '22023';
  end if;

  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 25 then
    raise exception 'Your cart must contain between 1 and 25 line items.' using errcode = '22023';
  end if;

  -- Reject duplicate product+variant lines in payload
  if (
    select count(*)
    from (
      select distinct i.product_id, coalesce(i.variant_id::text, 'default')
      from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
    ) d
  ) <> v_item_count then
    raise exception 'Duplicate cart lines were submitted. Refresh your cart and try again.' using errcode = '22023';
  end if;

  -- Validate every line against active products, active categories, variants, NGN currency, and current stock
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
    left join public.products p on p.id = i.product_id and p.active = true
    left join public.categories c on c.id = p.category_id and c.active = true
    left join public.product_variants pv
      on pv.id = i.variant_id and pv.product_id = p.id and pv.active = true
    where p.id is null
      or c.id is null
      or upper(coalesce(p.currency_code, 'NGN')) <> 'NGN'
      or i.quantity is null
      or i.quantity < 1
      or i.quantity > 20
      or (i.variant_id is not null and pv.id is null)
      or (
        i.variant_id is null
        and exists (
          select 1 from public.product_variants pv2 where pv2.product_id = p.id and pv2.active = true
        )
      )
      or i.quantity > coalesce(pv.stock_quantity, p.stock_quantity)
  ) then
    raise exception 'One or more items in your cart changed price, currency, or availability. Please review your cart.' using errcode = '22023';
  end if;

  v_tracking_code := 'NXV-' || upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 10));
  v_payment_reference := 'nxv_' || lower(encode(gen_random_bytes(12), 'hex'));

  insert into public.orders (
    user_id,
    tracking_code,
    customer_name,
    customer_email,
    customer_phone,
    delivery_address,
    delivery_city,
    delivery_state,
    delivery_postal_code,
    delivery_country_code,
    delivery_note,
    shipping_zone_id,
    shipping_zone_name,
    status,
    payment_status,
    payment_provider,
    payment_reference,
    currency_code
  )
  values (
    p_user_id,
    v_tracking_code,
    v_recipient_name,
    lower(btrim(p_customer_email)),
    v_phone,
    v_address,
    v_city,
    v_state,
    v_postal_code,
    v_country_code,
    v_note,
    v_zone.id,
    v_zone.name,
    'awaiting_payment',
    'pending',
    'paystack',
    v_payment_reference,
    'NGN'
  )
  returning id into v_order_id;

  insert into public.order_items (
    order_id,
    product_id,
    variant_id,
    product_name,
    variant_label,
    sku,
    unit_price_ngn,
    quantity,
    line_total_ngn,
    currency_code
  )
  select
    v_order_id,
    p.id,
    pv.id,
    p.name,
    pv.label,
    pv.sku,
    coalesce(pv.price_ngn, p.price_ngn),
    i.quantity,
    round(coalesce(pv.price_ngn, p.price_ngn) * i.quantity, 2),
    'NGN'
  from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
  join public.products p on p.id = i.product_id and p.active = true
  left join public.product_variants pv on pv.id = i.variant_id and pv.product_id = p.id and pv.active = true;

  select coalesce(sum(line_total_ngn), 0)
  into v_subtotal
  from public.order_items
  where order_id = v_order_id;

  if v_zone.free_shipping_threshold_ngn is not null and v_subtotal >= v_zone.free_shipping_threshold_ngn then
    v_shipping_fee := 0;
  else
    v_shipping_fee := v_zone.fee_ngn;
  end if;

  v_total := round(v_subtotal + v_shipping_fee, 2);

  update public.orders
  set
    subtotal_amount_ngn = v_subtotal,
    shipping_fee_ngn = v_shipping_fee,
    total_amount_ngn = v_total
  where id = v_order_id;

  return jsonb_build_object(
    'order_id', v_order_id,
    'tracking_code', v_tracking_code,
    'payment_reference', v_payment_reference,
    'subtotal_amount_ngn', v_subtotal,
    'shipping_fee_ngn', v_shipping_fee,
    'total_amount_ngn', v_total,
    'currency_code', 'NGN',
    'shipping_zone_name', v_zone.name
  );
end;
$$;

revoke all on function public.create_checkout_order(uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb) to service_role;

-- Idempotent server-only RPC called after Paystack webhook or server-side transaction verification.
create or replace function public.finalize_paid_paystack_order(
  p_payment_reference text,
  p_amount_kobo bigint,
  p_currency text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_expected_kobo bigint;
  v_shortfall boolean := false;
  v_current_stock integer;
  v_item record;
begin
  if length(btrim(coalesce(p_payment_reference, ''))) = 0 then
    raise exception 'Payment reference is required.' using errcode = '22023';
  end if;

  select *
  into v_order
  from public.orders
  where payment_reference = btrim(p_payment_reference)
  for update;

  if not found then
    raise exception 'Order not found for payment reference.' using errcode = 'P0002';
  end if;

  if v_order.payment_status = 'paid' then
    return jsonb_build_object(
      'order_id', v_order.id,
      'user_id', v_order.user_id,
      'tracking_code', v_order.tracking_code,
      'status', v_order.status,
      'payment_status', v_order.payment_status,
      'total_amount_ngn', v_order.total_amount_ngn,
      'currency_code', v_order.currency_code,
      'already_paid', true,
      'stock_shortfall', false
    );
  end if;

  v_expected_kobo := round(v_order.total_amount_ngn * 100)::bigint;
  if upper(btrim(coalesce(p_currency, ''))) <> upper(v_order.currency_code)
    or p_amount_kobo is null
    or p_amount_kobo < v_expected_kobo then
    raise exception 'Verified payment amount or currency did not match order total.' using errcode = '22023';
  end if;

  for v_item in
    select oi.product_id, oi.variant_id, oi.quantity
    from public.order_items oi
    where oi.order_id = v_order.id
    order by oi.product_id nulls last, oi.variant_id nulls last
  loop
    if v_item.variant_id is not null then
      select pv.stock_quantity
      into v_current_stock
      from public.product_variants pv
      where pv.id = v_item.variant_id
      for update;

      if not found or v_current_stock < v_item.quantity then
        v_shortfall := true;
      end if;

      update public.product_variants pv
      set stock_quantity = greatest(pv.stock_quantity - v_item.quantity, 0),
          updated_at = now()
      where pv.id = v_item.variant_id;
    elsif v_item.product_id is not null then
      select p.stock_quantity
      into v_current_stock
      from public.products p
      where p.id = v_item.product_id
      for update;

      if not found or v_current_stock < v_item.quantity then
        v_shortfall := true;
      end if;

      update public.products p
      set stock_quantity = greatest(p.stock_quantity - v_item.quantity, 0),
          updated_at = now()
      where p.id = v_item.product_id;
    end if;
  end loop;

  update public.orders
  set
    payment_status = 'paid',
    status = case when v_order.status = 'awaiting_payment' then 'confirmed' else v_order.status end,
    paid_at = coalesce(paid_at, now())
  where id = v_order.id
  returning * into v_order;

  return jsonb_build_object(
    'order_id', v_order.id,
    'user_id', v_order.user_id,
    'tracking_code', v_order.tracking_code,
    'status', v_order.status,
    'payment_status', v_order.payment_status,
    'total_amount_ngn', v_order.total_amount_ngn,
    'currency_code', v_order.currency_code,
    'already_paid', false,
    'stock_shortfall', v_shortfall
  );
end;
$$;

revoke all on function public.finalize_paid_paystack_order(text, bigint, text) from public, anon, authenticated;
grant execute on function public.finalize_paid_paystack_order(text, bigint, text) to service_role;

create or replace function public.mark_failed_paystack_order(p_payment_reference text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.orders
  set
    payment_status = 'failed',
    status = 'cancelled'
  where payment_reference = btrim(coalesce(p_payment_reference, ''))
    and payment_status in ('unpaid', 'pending');
end;
$$;

revoke all on function public.mark_failed_paystack_order(text) from public, anon, authenticated;
grant execute on function public.mark_failed_paystack_order(text) to service_role;

commit;

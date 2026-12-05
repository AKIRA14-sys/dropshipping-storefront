-- NEXTVO Nigerian Storefront & Admin-Editable Settings Migration:
-- 1. public.store_settings (editable from nextvo-admin, read live by nextvo-shop)
-- 2. public.store_reviews (5 honest placeholder slots, replaceable with real buyer reviews in nextvo-admin)
-- 3. Pay on Delivery (Commitment Fee subtracted from total) + Rider QR Balance Payment + 4-digit Rider PIN
-- 4. First-N Orders Auto-Counting Promo (Free Ibadan Delivery + Free Type-C Cable Gift, auto-stops at limit)
-- 5. Pre-dispatch WhatsApp test video request & Rider tracking fields

begin;

-- 1. Admin-editable singleton store settings table
create table if not exists public.store_settings (
  id text primary key default 'default' check (id = 'default'),
  owner_name text not null default 'Akira',
  store_location text not null default 'Ring Road / Challenge, Ibadan, Oyo State',
  whatsapp_number text not null default '08079239097',
  working_hours text not null default 'Mon–Sat, 8:00 AM – 7:00 PM (Fast human reply on WhatsApp)',
  pod_enabled boolean not null default true,
  pod_coverage text not null default 'ibadan_only' check (pod_coverage in ('ibadan_only', 'nationwide')),
  commitment_fee_ibadan_ngn numeric(12,2) not null default 1500 check (commitment_fee_ibadan_ngn >= 0),
  commitment_fee_outside_ngn numeric(12,2) not null default 2000 check (commitment_fee_outside_ngn >= 0),
  ibadan_delivery_fee_ngn numeric(12,2) not null default 1500 check (ibadan_delivery_fee_ngn >= 0),
  ibadan_cutoff_hour integer not null default 12 check (ibadan_cutoff_hour between 0 and 23),
  ibadan_same_day_note text not null default 'Order before 12:00 PM for same-day Ibadan delivery; after 12:00 PM arrives next day.',
  outside_ibadan_delivery_note text not null default '2–3 business days delivery outside Ibadan.',
  return_window_days_min integer not null default 3 check (return_window_days_min >= 1),
  return_window_days_max integer not null default 5 check (return_window_days_max >= return_window_days_min),
  return_policy_summary text not null default 'If an item does not work or arrives faulty, message NEXTVO on WhatsApp within 3–5 days with a short video of the fault for fast return or replacement.',
  first_orders_promo_enabled boolean not null default true,
  first_orders_promo_limit integer not null default 20 check (first_orders_promo_limit >= 0),
  first_orders_free_ibadan_delivery boolean not null default true,
  first_orders_gift_label text not null default 'Free Type-C Cable Gift',
  pre_dispatch_video_enabled boolean not null default true,
  inspect_before_balance_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

drop trigger if exists store_settings_updated_at on public.store_settings;
create trigger store_settings_updated_at
before update on public.store_settings
for each row execute function public.set_updated_at();

alter table public.store_settings enable row level security;
revoke all on public.store_settings from public, anon, authenticated;
grant select on public.store_settings to anon, authenticated;

drop policy if exists "Anyone can read store settings" on public.store_settings;
create policy "Anyone can read store settings"
  on public.store_settings
  for select
  to anon, authenticated
  using (true);

insert into public.store_settings (id)
values ('default')
on conflict (id) do nothing;

-- 2. Honest Customer Reviews table (5 placeholder slots — zero fake names; editable in nextvo-admin)
create table if not exists public.store_reviews (
  id uuid primary key default gen_random_uuid(),
  slot_number integer not null unique check (slot_number between 1 and 50),
  is_placeholder boolean not null default true,
  customer_name text not null default '[Customer Name]',
  customer_location text not null default 'Ibadan / Nigeria',
  customer_photo_url text,
  rating integer not null default 5 check (rating between 1 and 5),
  review_text text not null default '[Review Text — Reserved for real verified NEXTVO buyer feedback]',
  verified_purchase boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists store_reviews_updated_at on public.store_reviews;
create trigger store_reviews_updated_at
before update on public.store_reviews
for each row execute function public.set_updated_at();

alter table public.store_reviews enable row level security;
revoke all on public.store_reviews from public, anon, authenticated;
grant select on public.store_reviews to anon, authenticated;

drop policy if exists "Anyone can read active store reviews" on public.store_reviews;
create policy "Anyone can read active store reviews"
  on public.store_reviews
  for select
  to anon, authenticated
  using (active = true);

insert into public.store_reviews (slot_number, is_placeholder)
values (1, true), (2, true), (3, true), (4, true), (5, true)
on conflict (slot_number) do nothing;

-- Seed baseline shipping zones ONLY if no active shipping zones exist yet (editable in nextvo-admin)
do $$
begin
  if not exists (select 1 from public.shipping_zones where active = true) then
    insert into public.shipping_zones (
      slug, name, country_code, states, is_fallback, fee_ngn,
      free_shipping_threshold_ngn, estimated_days_min, estimated_days_max,
      delivery_note, display_order, active
    )
    values
      (
        'oyo-ibadan-local',
        'Ibadan & Oyo State Dispatch',
        'NG',
        array['Oyo'],
        false,
        1500,
        null,
        0,
        1,
        'Same-day inside Ibadan when ordered before 12pm; next-day after 12pm.',
        1,
        true
      ),
      (
        'southwest-express',
        'South-West Delivery (Lagos, Ogun, Osun, Ondo, Ekiti)',
        'NG',
        array['Lagos', 'Ogun', 'Osun', 'Ondo', 'Ekiti'],
        false,
        2500,
        null,
        2,
        3,
        '2–3 business days delivery from Ibadan.',
        2,
        true
      ),
      (
        'nigeria-nationwide',
        'Nationwide Delivery (All Other States & FCT)',
        'NG',
        '{}'::text[],
        true,
        3500,
        null,
        2,
        3,
        '2–3 business days nationwide delivery.',
        10,
        true
      )
    on conflict (slug) do nothing;
  end if;
end $$;

-- 3. Extend public.orders for Pay on Delivery, Commitment Fee, Rider QR Balance, PIN, and Video Proof
alter table public.orders drop constraint if exists orders_payment_status_check;
alter table public.orders add constraint orders_payment_status_check
  check (payment_status in ('unpaid', 'pending', 'commitment_paid', 'paid', 'failed', 'refunded', 'cancelled'));

alter table public.orders
  add column if not exists payment_plan text not null default 'pay_now'
    check (payment_plan in ('pay_now', 'pay_on_delivery')),
  add column if not exists commitment_fee_ngn numeric(12,2) not null default 0
    check (commitment_fee_ngn >= 0),
  add column if not exists amount_paid_ngn numeric(12,2) not null default 0
    check (amount_paid_ngn >= 0),
  add column if not exists balance_due_ngn numeric(12,2) not null default 0
    check (balance_due_ngn >= 0),
  add column if not exists balance_payment_reference text,
  add column if not exists balance_payment_token text,
  add column if not exists balance_paid_at timestamptz,
  add column if not exists delivery_pin text not null default '',
  add column if not exists request_test_video boolean not null default false,
  add column if not exists promo_free_delivery_applied boolean not null default false,
  add column if not exists promo_gift_label text not null default '',
  add column if not exists rider_name text not null default '',
  add column if not exists rider_phone text not null default '';

create unique index if not exists orders_balance_payment_reference_idx
  on public.orders (balance_payment_reference)
  where balance_payment_reference is not null;

create unique index if not exists orders_balance_payment_token_idx
  on public.orders (balance_payment_token)
  where balance_payment_token is not null;

-- 4. Public read-only RPC returning confirmed order count (for First-20 promo auto-counter)
create or replace function public.get_confirmed_order_count()
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select count(*)::integer
  from public.orders
  where payment_status in ('commitment_paid', 'paid');
$$;

grant execute on function public.get_confirmed_order_count() to anon, authenticated, service_role;

-- 5. Updated create_checkout_order supporting Pay Now, Pay on Delivery, Customer-Paid Shipping, and First-N Promo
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
  v_settings public.store_settings%rowtype;
  v_recipient_name text;
  v_phone text;
  v_address text;
  v_city text;
  v_state text;
  v_postal_code text;
  v_country_code text;
  v_note text;
  v_payment_plan text;
  v_request_test_video boolean;
  v_normalized_state text;
  v_is_ibadan boolean;
  v_is_oyo boolean;
  v_zone public.shipping_zones%rowtype;
  v_item_count integer;
  v_subtotal numeric(12,2);
  v_shipping_fee numeric(12,2);
  v_total numeric(12,2);
  v_commitment_fee numeric(12,2) := 0;
  v_payable_now numeric(12,2);
  v_balance_due numeric(12,2) := 0;
  v_confirmed_orders integer := 0;
  v_promo_active boolean := false;
  v_promo_free_delivery boolean := false;
  v_promo_gift text := '';
  v_order_id uuid;
  v_tracking_code text;
  v_payment_reference text;
  v_balance_token text := null;
  v_delivery_pin text;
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

  select * into v_settings from public.store_settings where id = 'default' limit 1;
  if not found then
    v_settings.pod_enabled := true;
    v_settings.pod_coverage := 'ibadan_only';
    v_settings.commitment_fee_ibadan_ngn := 1500;
    v_settings.commitment_fee_outside_ngn := 2000;
    v_settings.ibadan_delivery_fee_ngn := 1500;
    v_settings.first_orders_promo_enabled := true;
    v_settings.first_orders_promo_limit := 20;
    v_settings.first_orders_free_ibadan_delivery := true;
    v_settings.first_orders_gift_label := 'Free Type-C Cable Gift';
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
  v_payment_plan := lower(btrim(coalesce(p_delivery->>'paymentPlan', 'pay_now')));
  if v_payment_plan not in ('pay_now', 'pay_on_delivery') then
    raise exception 'Invalid payment option selected.' using errcode = '22023';
  end if;
  v_request_test_video := coalesce((p_delivery->>'requestTestVideo')::boolean, false);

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
  v_is_oyo := (v_normalized_state = 'oyo');
  v_is_ibadan := v_is_oyo and (
    position('ibadan' in lower(v_city)) > 0
    or position('ibadan' in lower(v_address)) > 0
    or lower(btrim(v_city)) in ('bodija', 'challenge', 'ring road', 'agodi', 'ui', 'akobo', 'mokola', 'apata', 'oluyole', 'dugbe', 'iwo road', 'moniya', 'ojoo', 'sango', 'eleyele', 'bashorun', 'felele')
  );

  if v_payment_plan = 'pay_on_delivery' then
    if not v_settings.pod_enabled then
      raise exception 'Pay on Delivery is currently unavailable. Please choose Pay Now.' using errcode = '22023';
    end if;
    if v_settings.pod_coverage = 'ibadan_only' and not v_is_oyo then
      raise exception 'Pay on Delivery with our local rider is available in Ibadan / Oyo State only. Please choose Pay Now for nationwide delivery.' using errcode = '22023';
    end if;
  end if;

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

  if (
    select count(*)
    from (
      select distinct i.product_id, coalesce(i.variant_id::text, 'default')
      from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
    ) d
  ) <> v_item_count then
    raise exception 'Duplicate cart lines were submitted. Refresh your cart and try again.' using errcode = '22023';
  end if;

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

  -- Check First-N Orders Promo auto-counter
  select public.get_confirmed_order_count() into v_confirmed_orders;
  if v_settings.first_orders_promo_enabled and v_confirmed_orders < v_settings.first_orders_promo_limit then
    v_promo_active := true;
    v_promo_gift := coalesce(v_settings.first_orders_gift_label, '');
    if v_is_ibadan and v_settings.first_orders_free_ibadan_delivery then
      v_promo_free_delivery := true;
    end if;
  end if;

  v_tracking_code := 'NXV-' || upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 10));
  v_payment_reference := 'nxv_' || lower(encode(gen_random_bytes(12), 'hex'));
  v_delivery_pin := lpad((floor(random() * 9000 + 1000)::integer)::text, 4, '0');
  if v_payment_plan = 'pay_on_delivery' then
    v_balance_token := 'pod_' || lower(encode(gen_random_bytes(16), 'hex'));
  end if;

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
    currency_code,
    payment_plan,
    balance_payment_token,
    delivery_pin,
    request_test_video,
    promo_free_delivery_applied,
    promo_gift_label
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
    'NGN',
    v_payment_plan,
    v_balance_token,
    v_delivery_pin,
    v_request_test_video,
    v_promo_free_delivery,
    v_promo_gift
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

  -- Customer always pays delivery fee unless First-20 Ibadan Promo or zone free-threshold applies
  if v_promo_free_delivery then
    v_shipping_fee := 0;
  elsif v_zone.free_shipping_threshold_ngn is not null and v_subtotal >= v_zone.free_shipping_threshold_ngn then
    v_shipping_fee := 0;
  elsif v_is_ibadan then
    v_shipping_fee := greatest(coalesce(v_settings.ibadan_delivery_fee_ngn, v_zone.fee_ngn), 0);
  else
    v_shipping_fee := v_zone.fee_ngn;
  end if;

  v_total := round(v_subtotal + v_shipping_fee, 2);

  if v_payment_plan = 'pay_on_delivery' then
    v_commitment_fee := case
      when v_is_ibadan then v_settings.commitment_fee_ibadan_ngn
      else v_settings.commitment_fee_outside_ngn
    end;
    v_commitment_fee := least(v_commitment_fee, v_total);
    v_payable_now := v_commitment_fee;
    v_balance_due := greatest(round(v_total - v_commitment_fee, 2), 0);
  else
    v_commitment_fee := 0;
    v_payable_now := v_total;
    v_balance_due := 0;
  end if;

  update public.orders
  set
    subtotal_amount_ngn = v_subtotal,
    shipping_fee_ngn = v_shipping_fee,
    total_amount_ngn = v_total,
    commitment_fee_ngn = v_commitment_fee,
    balance_due_ngn = v_balance_due
  where id = v_order_id;

  return jsonb_build_object(
    'order_id', v_order_id,
    'tracking_code', v_tracking_code,
    'payment_reference', v_payment_reference,
    'payment_plan', v_payment_plan,
    'subtotal_amount_ngn', v_subtotal,
    'shipping_fee_ngn', v_shipping_fee,
    'total_amount_ngn', v_total,
    'commitment_fee_ngn', v_commitment_fee,
    'payable_now_ngn', v_payable_now,
    'balance_due_ngn', v_balance_due,
    'balance_payment_token', v_balance_token,
    'delivery_pin', v_delivery_pin,
    'promo_free_delivery_applied', v_promo_free_delivery,
    'promo_gift_label', v_promo_gift,
    'currency_code', 'NGN',
    'shipping_zone_name', v_zone.name
  );
end;
$$;

revoke all on function public.create_checkout_order(uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb) to service_role;

-- 6. Updated finalize_paid_paystack_order handling:
--    a) Full upfront payment (pay_now)
--    b) Commitment Fee payment (pay_on_delivery -> commitment_paid, stock reserved)
--    c) Rider QR Code Balance payment (balance_payment_reference -> paid, balance_due_ngn = 0)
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
  v_ref text;
  v_order public.orders%rowtype;
  v_is_balance_payment boolean := false;
  v_expected_ngn numeric(12,2);
  v_expected_kobo bigint;
  v_shortfall boolean := false;
  v_current_stock integer;
  v_item record;
begin
  v_ref := btrim(coalesce(p_payment_reference, ''));
  if length(v_ref) = 0 then
    raise exception 'Payment reference is required.' using errcode = '22023';
  end if;

  select *
  into v_order
  from public.orders
  where payment_reference = v_ref or balance_payment_reference = v_ref
  for update;

  if not found then
    raise exception 'Order not found for payment reference.' using errcode = 'P0002';
  end if;

  v_is_balance_payment := (v_order.balance_payment_reference is not null and v_order.balance_payment_reference = v_ref);

  -- Idempotency checks
  if v_order.payment_status = 'paid' then
    return jsonb_build_object(
      'order_id', v_order.id,
      'user_id', v_order.user_id,
      'tracking_code', v_order.tracking_code,
      'status', v_order.status,
      'payment_status', v_order.payment_status,
      'payment_plan', v_order.payment_plan,
      'total_amount_ngn', v_order.total_amount_ngn,
      'amount_paid_ngn', v_order.amount_paid_ngn,
      'balance_due_ngn', v_order.balance_due_ngn,
      'currency_code', v_order.currency_code,
      'already_paid', true,
      'stock_shortfall', false
    );
  end if;

  if not v_is_balance_payment and v_order.payment_status = 'commitment_paid' then
    return jsonb_build_object(
      'order_id', v_order.id,
      'user_id', v_order.user_id,
      'tracking_code', v_order.tracking_code,
      'status', v_order.status,
      'payment_status', v_order.payment_status,
      'payment_plan', v_order.payment_plan,
      'total_amount_ngn', v_order.total_amount_ngn,
      'amount_paid_ngn', v_order.amount_paid_ngn,
      'balance_due_ngn', v_order.balance_due_ngn,
      'currency_code', v_order.currency_code,
      'already_paid', true,
      'stock_shortfall', false
    );
  end if;

  if v_is_balance_payment then
    v_expected_ngn := v_order.balance_due_ngn;
  elsif v_order.payment_plan = 'pay_on_delivery' then
    v_expected_ngn := v_order.commitment_fee_ngn;
  else
    v_expected_ngn := v_order.total_amount_ngn;
  end if;

  v_expected_kobo := round(v_expected_ngn * 100)::bigint;
  if upper(btrim(coalesce(p_currency, ''))) <> upper(v_order.currency_code)
    or p_amount_kobo is null
    or p_amount_kobo < v_expected_kobo then
    raise exception 'Verified payment amount or currency did not match expected amount.' using errcode = '22023';
  end if;

  -- Decrement stock only on the initial payment (never twice on Rider QR balance payment)
  if not v_is_balance_payment then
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
  end if;

  if v_is_balance_payment then
    update public.orders
    set
      payment_status = 'paid',
      amount_paid_ngn = v_order.total_amount_ngn,
      balance_due_ngn = 0,
      balance_paid_at = coalesce(balance_paid_at, now()),
      paid_at = coalesce(paid_at, now())
    where id = v_order.id
    returning * into v_order;
  elsif v_order.payment_plan = 'pay_on_delivery' and v_order.balance_due_ngn > 0 then
    update public.orders
    set
      payment_status = 'commitment_paid',
      status = case when v_order.status = 'awaiting_payment' then 'confirmed' else v_order.status end,
      amount_paid_ngn = v_order.commitment_fee_ngn,
      paid_at = coalesce(paid_at, now())
    where id = v_order.id
    returning * into v_order;
  else
    update public.orders
    set
      payment_status = 'paid',
      status = case when v_order.status = 'awaiting_payment' then 'confirmed' else v_order.status end,
      amount_paid_ngn = v_order.total_amount_ngn,
      balance_due_ngn = 0,
      paid_at = coalesce(paid_at, now())
    where id = v_order.id
    returning * into v_order;
  end if;

  return jsonb_build_object(
    'order_id', v_order.id,
    'user_id', v_order.user_id,
    'tracking_code', v_order.tracking_code,
    'status', v_order.status,
    'payment_status', v_order.payment_status,
    'payment_plan', v_order.payment_plan,
    'total_amount_ngn', v_order.total_amount_ngn,
    'amount_paid_ngn', v_order.amount_paid_ngn,
    'balance_due_ngn', v_order.balance_due_ngn,
    'currency_code', v_order.currency_code,
    'already_paid', false,
    'stock_shortfall', v_shortfall
  );
end;
$$;

revoke all on function public.finalize_paid_paystack_order(text, bigint, text) from public, anon, authenticated;
grant execute on function public.finalize_paid_paystack_order(text, bigint, text) to service_role;

commit;

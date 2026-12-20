-- Migration 014: NEXTVO storefront pre-order integration adapter (STOREFRONT SIDE).
--
-- PROPOSED by the storefront integration session. MUST be reviewed and applied by
-- hand in the Supabase SQL editor. DO NOT auto-apply to production.
--
-- Builds on the LIVE checkout function (migration 011: 5-arg create_checkout_order
-- with p_profile_id birthday credit). This migration replaces it with a 6-arg
-- version (p_pre_order jsonb default null LAST) so existing 5-arg call sites keep
-- working unchanged, while pre-order acknowledgement validation and purchase-time
-- snapshots run inside the same transaction.
--
-- Contents:
--   1. products: public fulfilment columns (type, enabled flag, estimate days, message).
--   2. store_settings.pre_order_enabled (Admin-controlled global kill switch).
--   3. order_items: purchase-time fulfilment snapshots + fulfilment_status/history.
--   4. create_checkout_order (6-arg): server-side pre-order ack gate (errcode 42023),
--      pre-order stock exemption ONLY for fully-valid configs (fail-closed), and
--      snapshot writes from the product row at order creation.
--   5. Payment confirmation (verified webhook/server routes) advances PRE_ORDER
--      lines from 'pending' to 'pre_order_confirmed' - done app-side, idempotent.
--
-- All names are marked PROVISIONAL until the NEXTVO Admin pre-order contracts are
-- merged; see docs/preorder-admin-integration.md for the reconciliation checklist.

-- 1. Product fulfilment configuration (public, read by the storefront catalog)
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.products
  add column if not exists fulfilment_type text not null default 'IN_STOCK',
  add column if not exists pre_order_enabled boolean not null default false,
  add column if not exists pre_order_estimate_min_days integer,
  add column if not exists pre_order_estimate_max_days integer,
  add column if not exists pre_order_message text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.products'::regclass
      and conname = 'products_fulfilment_type_check'
  ) then
    alter table public.products
      add constraint products_fulfilment_type_check
      check (fulfilment_type in ('IN_STOCK', 'PRE_ORDER'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.products'::regclass
      and conname = 'products_pre_order_estimate_range_check'
  ) then
    alter table public.products
      add constraint products_pre_order_estimate_range_check
      check (
        (fulfilment_type <> 'PRE_ORDER')
        or (
          pre_order_enabled
          and pre_order_estimate_min_days between 1 and 120
          and pre_order_estimate_max_days between pre_order_estimate_min_days and 180
        )
      );
  end if;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Global Admin kill switch (shared settings row the Admin control center edits)
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.store_settings
  add column if not exists pre_order_enabled boolean not null default false;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Order-item fulfilment snapshots (purchase-time truth; never rewritten later)
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.order_items
  add column if not exists fulfilment_type text not null default 'IN_STOCK',
  add column if not exists fulfilment_status text not null default 'local',
  add column if not exists fulfilment_history jsonb not null default '[]'::jsonb,
  add column if not exists pre_order_ack_at timestamptz,
  add column if not exists pre_order_ack_text text,
  add column if not exists estimated_delivery_start date,
  add column if not exists estimated_delivery_end date,
  add column if not exists supplier_tracking_number text,
  add column if not exists supplier_tracking_url text,
  add column if not exists local_tracking_number text,
  add column if not exists local_tracking_url text,
  add column if not exists tracking_updated_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.order_items'::regclass
      and conname = 'order_items_fulfilment_type_check'
  ) then
    alter table public.order_items
      add constraint order_items_fulfilment_type_check
      check (fulfilment_type in ('IN_STOCK', 'PRE_ORDER'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.order_items'::regclass
      and conname = 'order_items_fulfilment_status_check'
  ) then
    alter table public.order_items
      add constraint order_items_fulfilment_status_check
      check (fulfilment_status in (
        'local',                              -- in-stock line: order.status drives display
        'pending',                            -- pre-order line reserved, awaiting payment
        'pre_order_confirmed',                -- "Pre-Order Confirmed — Waiting for Supplier Order"
        'waiting_for_supplier',
        'ordered_from_supplier',
        'awaiting_supplier_dispatch',
        'in_transit',
        'arrived_nigeria',
        'with_speedaf',
        'out_for_delivery',
        'delivered',
        'delayed',
        'cancelled_refunded'
      ));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.order_items'::regclass
      and conname = 'order_items_fulfilment_history_check'
  ) then
    alter table public.order_items
      add constraint order_items_fulfilment_history_check
      check (jsonb_typeof(fulfilment_history) = 'array');
  end if;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Order creation with server-side pre-order acknowledgement validation.
--    Replaces the 011 function; the body is the proven 011 body plus:
--      a) pre-order stock exemption for fully-valid pre-order configurations only
--         (published, enabled globally AND per product, estimates present/valid),
--         and hard rejection of PRE_ORDER lines with invalid/disabled config;
--      b) an acknowledgement gate: every PRE_ORDER line requires a matching entry
--         in p_pre_order->'acknowledgements' (product_id + variant_id + ackText
--         10-500 chars + acknowledged=true) or the order is refused (errcode 42023);
--      c) purchase-time fulfilment snapshots written straight from the product row.
-- ---------------------------------------------------------------------------

drop function if exists public.create_checkout_order(uuid, text, jsonb, jsonb, uuid);
drop function if exists public.create_checkout_order(uuid, text, jsonb, jsonb, uuid, jsonb);

create or replace function public.create_checkout_order(
  p_user_id uuid,
  p_customer_email text,
  p_delivery jsonb,
  p_items jsonb,
  p_profile_id uuid default null,
  p_pre_order jsonb default null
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
  v_discount numeric(12,2) := 0;
  v_discount_label text := '';
  v_discount_credit_id uuid := null;
  v_total numeric(12,2);
  v_commitment_fee numeric(12,2) := 0;
  v_payable_now numeric(12,2);
  v_balance_due numeric(12,2) := 0;
  v_confirmed_orders integer := 0;
  v_promo_active boolean := false;
  v_promo_free_delivery boolean := false;
  v_promo_gift text := '';
  v_credit jsonb;
  v_order_id uuid;
  v_tracking_code text;
  v_payment_reference text;
  v_balance_token text := null;
  v_delivery_pin text;
  v_pre_order_count integer := 0;
  v_acks jsonb;
  v_po record;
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
      or (
        not (
          coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
          and coalesce(p.pre_order_enabled, false)
          and coalesce(v_settings.pre_order_enabled, false)
          and p.pre_order_estimate_min_days is not null
          and p.pre_order_estimate_max_days is not null
          and p.pre_order_estimate_min_days > 0
          and p.pre_order_estimate_max_days >= p.pre_order_estimate_min_days
        )
        and i.quantity > coalesce(pv.stock_quantity, p.stock_quantity)
      )
      or (
        coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
        and not (
          coalesce(p.pre_order_enabled, false)
          and coalesce(v_settings.pre_order_enabled, false)
          and p.pre_order_estimate_min_days is not null
          and p.pre_order_estimate_max_days is not null
          and p.pre_order_estimate_min_days > 0
          and p.pre_order_estimate_max_days >= p.pre_order_estimate_min_days
        )
      )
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

  -- Pre-order acknowledgement gate (014). Every PRE_ORDER line in this order
  -- must carry a matching acknowledgement entry: same product_id + variant_id,
  -- acknowledged = true, and the displayed acknowledgement text (10-500 chars).
  -- The frontend checkbox alone is never sufficient; this check is the gate.
  v_acks := coalesce(p_pre_order, '{}'::jsonb);
  if jsonb_typeof(v_acks) <> 'object' then
    v_acks := '{}'::jsonb;
  end if;

  select count(*)
  into v_pre_order_count
  from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
  join public.products p on p.id = i.product_id and p.active = true
  where coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER';

  if v_pre_order_count > 0 then
    for v_po in
      select
        i.product_id,
        i.variant_id,
        p.name as product_name
      from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
      join public.products p on p.id = i.product_id and p.active = true
      where coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
    loop
      if not exists (
        select 1
        from jsonb_array_elements(coalesce(v_acks->'acknowledgements', '[]'::jsonb)) as a(value)
        where a.value->>'product_id' = v_po.product_id::text
          and coalesce(a.value->>'variant_id', '') = coalesce(v_po.variant_id::text, '')
          and coalesce((a.value->>'acknowledged')::boolean, false) = true
          and length(btrim(coalesce(a.value->>'ackText', ''))) between 10 and 500
      ) then
        raise exception
          'Pre-Order acknowledgement is required for: % (ID: %).'
          , v_po.product_name, v_po.product_id
          using errcode = '42023';
      end if;
    end loop;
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
    currency_code,
    fulfilment_type,
    pre_order_ack_at,
    pre_order_ack_text,
    pre_order_estimate_min_days,
    pre_order_estimate_max_days,
    estimated_delivery_start,
    estimated_delivery_end,
    pre_order_message_snapshot,
    fulfilment_status,
    fulfilment_history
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
    'NGN',
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER' then 'PRE_ORDER' else 'IN_STOCK' end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER' then now() else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER' then ack.ack_text else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER' then p.pre_order_estimate_min_days else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER' then p.pre_order_estimate_max_days else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
         then current_date + p.pre_order_estimate_min_days else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
         then current_date + p.pre_order_estimate_max_days else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
         then nullif(btrim(coalesce(p.pre_order_message, '')), '') else null end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER' then 'pending' else 'local' end,
    case when coalesce(p.fulfilment_type, 'IN_STOCK') = 'PRE_ORDER'
         then jsonb_build_array(jsonb_build_object('status', 'pending', 'at', now()::text))
         else '[]'::jsonb end
  from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
  join public.products p on p.id = i.product_id and p.active = true
  left join public.product_variants pv on pv.id = i.variant_id and pv.product_id = p.id and pv.active = true
  left join lateral (
    select btrim(a.value->>'ackText') as ack_text
    from jsonb_array_elements(coalesce(v_acks->'acknowledgements', '[]'::jsonb)) as a(value)
    where a.value->>'product_id' = p.id::text
      and coalesce(a.value->>'variant_id', '') = coalesce(i.variant_id::text, '')
      and coalesce((a.value->>'acknowledged')::boolean, false) = true
    limit 1
  ) ack on true;

  select coalesce(sum(line_total_ngn), 0)
  into v_subtotal
  from public.order_items
  where order_id = v_order_id;

  -- Birthday credit is applied to the item subtotal, never to shipping.
  if p_profile_id is not null then
    v_credit := public.claim_birthday_credit(p_profile_id, v_subtotal);
    if coalesce((v_credit->>'applied')::boolean, false) then
      v_discount_credit_id := (v_credit->>'credit_id')::uuid;
      v_discount := least(round((v_credit->>'amount_ngn')::numeric, 2), v_subtotal);
      v_discount_label := 'Birthday gift';
    end if;
  end if;

  -- Customer always pays delivery fee unless First-N Ibadan Promo or zone free-threshold applies
  if v_promo_free_delivery then
    v_shipping_fee := 0;
  elsif v_zone.free_shipping_threshold_ngn is not null and v_subtotal >= v_zone.free_shipping_threshold_ngn then
    v_shipping_fee := 0;
  elsif v_is_ibadan then
    v_shipping_fee := greatest(coalesce(v_settings.ibadan_delivery_fee_ngn, v_zone.fee_ngn), 0);
  else
    v_shipping_fee := v_zone.fee_ngn;
  end if;

  v_total := round(greatest(v_subtotal - v_discount, 0) + v_shipping_fee, 2);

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
    discount_amount_ngn = v_discount,
    discount_label = v_discount_label,
    discount_credit_id = v_discount_credit_id,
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
    'discount_amount_ngn', v_discount,
    'discount_label', v_discount_label,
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
end $$;

revoke all on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------

-- 5. Payment confirmation advances pre-order lines to
--    "Pre-Order Confirmed - Waiting for Supplier Order" (fulfilment_status =
--    'pre_order_confirmed'). This step runs in the storefront's TRUSTED payment
--    confirmation paths (Paystack webhook + the server verify route, after
--    finalize_paid_paystack_order succeeds) as an idempotent UPDATE:
--
--      update public.order_items
--      set fulfilment_status = 'pre_order_confirmed',
--          fulfilment_history = fulfilment_history || jsonb_build_array(
--            jsonb_build_object('status', 'pre_order_confirmed', 'at', now()::text))
--      where order_id = :order_id
--        and fulfilment_type = 'PRE_ORDER'
--        and fulfilment_status = 'pending';
--
--    The storefront NEVER orders from the supplier; suppliers are ordered by the
--    NEXTVO Admin panel only.

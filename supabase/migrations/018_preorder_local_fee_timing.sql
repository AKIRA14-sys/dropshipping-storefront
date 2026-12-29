-- Migration 018: take pre-order local delivery fees out of the initial checkout
-- total. REVIEW AND APPLY MANUALLY; no SQL is executed by tests/application.
--
-- Prerequisites: migration 017 (and the Admin pre-order migrations it depends on)
-- must already be present. This migration only redefines the six-argument
-- create_checkout_order function from 017, adds a helper, and adds one
-- order column. It does not change the payment finalizer, Paystack webhook,
-- the Admin ledger, or the POD balance route.
--
-- Rule: each parcel's local delivery fee is evaluated on its own subtotal, using
-- the same zone, Ibadan, promo, and free-threshold inputs as before.
--   * In-stock lines: the fee is charged in the initial checkout total.
--   * Pre-order lines: the fee is NOT charged now. It is recorded in
--     orders.preorder_local_delivery_fee_ngn and is payable when the order
--     reaches NEXTVO. Collecting that later fee is not implemented here.
-- The birthday credit still applies to the full item subtotal and never to
-- shipping, and the same discount cap remains.
--
-- Rollback: restore 017's six-argument create_checkout_order. Leave the new
-- column in place; it defaults to 0. Do not drop order history.

begin;

alter table public.orders
  add column if not exists preorder_local_delivery_fee_ngn numeric(12,2) not null default 0;

alter table public.orders
  drop constraint if exists orders_preorder_local_delivery_fee_nonnegative;
alter table public.orders
  add constraint orders_preorder_local_delivery_fee_nonnegative
  check (preorder_local_delivery_fee_ngn >= 0);

-- Pure per-parcel fee rule, copied from 011/017 semantics.
create or replace function public.nextvo_parcel_local_fee(
  p_subtotal numeric,
  p_promo_free_delivery boolean,
  p_is_ibadan boolean,
  p_zone_fee numeric,
  p_zone_threshold numeric,
  p_ibadan_fee numeric
)
returns numeric
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when p_subtotal <= 0 then 0
    when coalesce(p_promo_free_delivery, false) then 0
    when p_zone_threshold is not null and p_subtotal >= p_zone_threshold then 0
    when coalesce(p_is_ibadan, false) then greatest(coalesce(p_ibadan_fee, p_zone_fee), 0)
    else p_zone_fee
  end;
$$;

create or replace function public.create_checkout_order(
  p_user_id uuid,
  p_customer_email text,
  p_delivery jsonb,
  p_items jsonb,
  p_profile_id uuid,
  p_pre_order jsonb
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
  v_in_stock_subtotal numeric(12,2) := 0;
  v_preorder_subtotal numeric(12,2) := 0;
  v_deferred_preorder_fee numeric(12,2) := 0;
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
  v_acks jsonb;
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

  -- Lock submitted product rows before validation and the Admin capture trigger.
  -- Lock their variants in the same deterministic order too, so a concurrent
  -- option/stock edit cannot make the validation and inserted order disagree.
  -- The locks last until commit/rollback.
  perform 1
  from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
  join public.products p on p.id = i.product_id
  order by p.id
  for update of p;

  perform 1
  from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
  join public.products p on p.id = i.product_id
  join public.product_variants pv on pv.product_id = p.id
  order by p.id, pv.id
  for update of pv;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
    left join public.products p on p.id = i.product_id and p.active = true
    left join public.categories c on c.id = p.category_id and c.active = true
    left join public.product_variants pv
      on pv.id = i.variant_id and pv.product_id = p.id and pv.active = true
    where p.id is null
      or c.id is null
      or p.fulfilment_type is null
      or p.preorder_enabled is null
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
        p.fulfilment_type <> 'pre_order'
        and i.quantity > case
          when i.variant_id is not null then coalesce(pv.stock_quantity, 0)
          else coalesce(p.stock_quantity, 0)
        end
      )
  ) then
    raise exception 'One or more items in your cart changed price, currency, or availability. Please review your cart.' using errcode = '22023';
  end if;

  -- Admin's per-product pre-order contract. There is no global purchase switch.
  -- Zero is a valid estimate; invalid/paused pre-orders are never sold as stock.
  v_acks := coalesce(p_pre_order, '{}'::jsonb);
  if jsonb_typeof(v_acks) <> 'object' then v_acks := '{}'::jsonb; end if;
  if jsonb_typeof(coalesce(v_acks->'acknowledgements', '[]'::jsonb)) <> 'array' then
    raise exception 'Pre-Order acknowledgement payload is invalid.' using errcode = '42023';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
    join public.products p on p.id = i.product_id and p.active = true
    where p.fulfilment_type is null
       or p.fulfilment_type not in ('in_stock', 'pre_order')
       or p.preorder_enabled is null
       or (p.fulfilment_type = 'in_stock' and p.preorder_enabled)
       or (
         p.fulfilment_type = 'pre_order' and not (
           coalesce(p.preorder_enabled, false)
           and p.preorder_delivery_min_days is not null
           and p.preorder_delivery_max_days is not null
           and p.preorder_delivery_min_days >= 0
           and p.preorder_delivery_max_days >= p.preorder_delivery_min_days
         )
       )
  ) then
    raise exception 'One or more items changed price, currency, or availability. Review your cart.' using errcode = '22023';
  end if;

  -- The canonical text is rebuilt from fresh database values. Client-supplied
  -- estimates, messages, and prose cannot authorize a pre-order line.
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as i(product_id uuid, variant_id uuid, quantity integer)
    join public.products p on p.id = i.product_id and p.active = true
    where p.fulfilment_type = 'pre_order'
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(v_acks->'acknowledgements', '[]'::jsonb)) as a(value)
        where a.value->>'product_id' = p.id::text
          and coalesce(a.value->>'variant_id', '') = coalesce(i.variant_id::text, '')
          and a.value->'acknowledged' = 'true'::jsonb
          and a.value->>'ackText' =
            'I understand this is a Pre-Order product. It ships from overseas and estimated delivery takes ' ||
            p.preorder_delivery_min_days || '–' || p.preorder_delivery_max_days ||
            ' days (estimate, not a guaranteed date). Overseas shipping is included in the displayed product price. ' ||
            'The applicable local delivery fee is payable separately when the order reaches NEXTVO in Nigeria. ' ||
            'Payment is required to place a pre-order. Delivery estimates are not guaranteed dates. ' ||
            'Tracking information will be provided when available after supplier dispatch.'
      )
  ) then
    raise exception 'Pre-Order acknowledgement is required for every pre-order line.' using errcode = '42023';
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

  -- Fail the whole transaction if Admin's capture trigger did not create a
  -- matching purchase-time snapshot. Never invent a snapshot in Storefront SQL.
  if exists (
    select 1
    from public.order_items oi
    join public.products p on p.id = oi.product_id
    left join public.nextvo_order_item_fulfilment f
      on f.order_item_id = oi.id and f.order_id = oi.order_id
    where oi.order_id = v_order_id
      and p.fulfilment_type = 'pre_order'
      and (
        f.order_item_id is null
        or f.fulfilment_type <> 'pre_order'
        or f.preorder_delivery_min_days is distinct from p.preorder_delivery_min_days
        or f.preorder_delivery_max_days is distinct from p.preorder_delivery_max_days
        or f.preorder_message is distinct from p.preorder_message
      )
  ) then
    raise exception 'Pre-Order fulfilment snapshot could not be captured. No order was created.'
      using errcode = 'P0001';
  end if;

  -- The Admin AFTER INSERT trigger has now captured each pre-order snapshot.
  -- Record only the customer's accepted terms; never alter snapshot/payment state.
  insert into public.nextvo_order_fulfilment_events (
    order_id, order_item_id, event_type, detail, actor_id, actor_kind
  )
  select
    oi.order_id, oi.id, 'customer_preorder_acknowledged',
    jsonb_build_object('ackText', a.value->>'ackText'), o.user_id, 'storefront'
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  join public.products p on p.id = oi.product_id
  join public.nextvo_order_item_fulfilment f
    on f.order_item_id = oi.id and f.order_id = oi.order_id
  join lateral (
    select value
    from jsonb_array_elements(coalesce(v_acks->'acknowledgements', '[]'::jsonb)) as a(value)
    where value->>'product_id' = oi.product_id::text
      and coalesce(value->>'variant_id', '') = coalesce(oi.variant_id::text, '')
      and value->'acknowledged' = 'true'::jsonb
      and value->>'ackText' =
        'I understand this is a Pre-Order product. It ships from overseas and estimated delivery takes ' ||
        p.preorder_delivery_min_days || '–' || p.preorder_delivery_max_days ||
        ' days (estimate, not a guaranteed date). Overseas shipping is included in the displayed product price. ' ||
        'The applicable local delivery fee is payable separately when the order reaches NEXTVO in Nigeria. ' ||
        'Payment is required to place a pre-order. Delivery estimates are not guaranteed dates. ' ||
        'Tracking information will be provided when available after supplier dispatch.'
    limit 1
  ) a on true
  where oi.order_id = v_order_id and f.fulfilment_type = 'pre_order';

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

  -- Split the subtotal by fulfilment. Each parcel's local fee is evaluated alone.
  select
    coalesce(sum(oi.line_total_ngn) filter (where f.fulfilment_type = 'pre_order'), 0),
    coalesce(sum(oi.line_total_ngn) filter (where f.fulfilment_type is distinct from 'pre_order'), 0)
  into v_preorder_subtotal, v_in_stock_subtotal
  from public.order_items oi
  left join public.nextvo_order_item_fulfilment f
    on f.order_item_id = oi.id and f.order_id = oi.order_id
  where oi.order_id = v_order_id;

  -- In-stock parcel: charged in this checkout total, using the existing rules.
  v_shipping_fee := case
    when v_in_stock_subtotal > 0 then public.nextvo_parcel_local_fee(
      v_in_stock_subtotal, v_promo_free_delivery, v_is_ibadan,
      v_zone.fee_ngn, v_zone.free_shipping_threshold_ngn, v_settings.ibadan_delivery_fee_ngn)
    else 0
  end;

  -- Pre-order parcel: the same rule, recorded but NOT added to this total.
  v_deferred_preorder_fee := case
    when v_preorder_subtotal > 0 then public.nextvo_parcel_local_fee(
      v_preorder_subtotal, v_promo_free_delivery, v_is_ibadan,
      v_zone.fee_ngn, v_zone.free_shipping_threshold_ngn, v_settings.ibadan_delivery_fee_ngn)
    else 0
  end;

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
    balance_due_ngn = v_balance_due,
    preorder_local_delivery_fee_ngn = v_deferred_preorder_fee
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
    'shipping_zone_name', v_zone.name,
    'preorder_local_delivery_fee_ngn', v_deferred_preorder_fee
  );
end $$;

revoke all on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid, jsonb)
  to service_role;

-- Preserve migration 011's existing five-argument API (including its default
-- profile id). Pre-order callers use the explicit six-argument form above.
create or replace function public.create_checkout_order(
  p_user_id uuid, p_customer_email text, p_delivery jsonb, p_items jsonb, p_profile_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
begin
  return public.create_checkout_order(p_user_id, p_customer_email, p_delivery, p_items, p_profile_id, '{}'::jsonb);
end;
$$;
revoke all on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid)
  to service_role;

commit;

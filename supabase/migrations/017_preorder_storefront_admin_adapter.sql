-- Migration 017: reconcile Storefront checkout with the existing Admin pre-order
-- implementation. REVIEW AND APPLY MANUALLY; no SQL is executed by tests/application.
--
-- STATUS: PROPOSED / REVIEW ONLY. Do not apply automatically or to production.
-- The committed migration 014 is the obsolete provisional adapter and must not be
-- applied as part of this repair. Its live state was not inspected.
--
-- Prerequisites: Storefront migrations 010 and 011 and Admin migrations
-- 20261217100000 and 20261217110000 must already be present. Admin owns products.fulfilment_type,
-- preorder_enabled, estimates/message, nextvo_order_item_fulfilment, its capture
-- trigger/event log, RLS, and the nextvo_verified_payments confirmation trigger.
-- Do not duplicate those structures or add a global store_settings switch.
--
-- The checkout function below is migration 011's existing body with per-product
-- pre-order validation, mandatory exact acknowledgement, and pre-order stock
-- exemption. Credits, promotions, and shipping are unchanged. The finalizer
-- override preserves migration 010's payment/POD behavior while skipping physical
-- stock reservation for lines captured as pre-orders. Admin's capture trigger
-- snapshots the order item; the acknowledgement is an append-only event. Client
-- estimates/messages/statuses are never authoritative.
--
-- get_storefront_order_fulfilment is a customer-owned, security-definer safe read.
-- It returns only public snapshot fields, tracking, and status/timestamp history;
-- supplier costs, profit, admin notes, and raw event details are never selected.
-- Rollback: restore migration 011's five-argument checkout and migration 010's
-- finalizer, restore Admin's original confirmation function, then drop only the
-- six-argument checkout, ledger RPC, and safe-read RPC. Do not drop Admin tables,
-- triggers, events, snapshots, or ledger history.

begin;

-- Fail closed before changing checkout if the obsolete provisional adapter or
-- Admin's schema is present in an unexpected state. Never repair this by deleting
-- existing order, fulfilment, or payment data.
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and (
        (table_name = 'products' and column_name in (
          'pre_order_enabled', 'pre_order_estimate_min_days',
          'pre_order_estimate_max_days', 'pre_order_message'
        ))
        or (table_name = 'store_settings' and column_name = 'pre_order_enabled')
        or (table_name = 'order_items' and column_name in (
          'fulfilment_type', 'fulfilment_status', 'fulfilment_history',
          'pre_order_ack_at', 'pre_order_ack_text', 'estimated_delivery_start',
          'estimated_delivery_end', 'supplier_tracking_number',
          'supplier_tracking_url', 'local_tracking_number', 'local_tracking_url',
          'tracking_updated_at'
        ))
      )
  ) then
    raise exception 'Obsolete migration 014 objects are present; do not apply 014 or 017 until an owner reviews and removes only the obsolete adapter artifacts.';
  end if;

  -- Verify the expected existing checkout API.
  if to_regprocedure(
    'public.create_checkout_order(uuid,text,jsonb,jsonb,uuid)'
  ) is null then
    raise exception
      'Expected five-argument checkout function is missing. Review before applying 017.';
  end if;

  -- Verify the existing Paystack finalizer.
  if to_regprocedure(
    'public.finalize_paid_paystack_order(text,bigint,text)'
  ) is null then
    raise exception
      'Expected Paystack finalizer is missing. Review before applying 017.';
  end if;

  -- Never silently overwrite an independently installed payment ledger RPC.
  if to_regprocedure(
    'public.record_verified_paystack_payment(text,uuid,bigint,text)'
  ) is not null then
    raise exception
      'Payment ledger RPC already exists. Review its implementation before applying 017.';
  end if;

  if to_regclass('public.nextvo_order_item_fulfilment') is null
     or to_regclass('public.nextvo_order_fulfilment_events') is null
     or to_regclass('public.nextvo_verified_payments') is null
     or to_regprocedure('public.nextvo_capture_preorder_fulfilment()') is null then
    raise exception 'Apply Admin pre-order foundation/capture migrations before 017.';
  end if;
  if not exists (
    select 1
    from pg_trigger t
    where t.tgrelid = 'public.order_items'::regclass
      and t.tgname = 'nextvo_capture_preorder_fulfilment_trg'
      and not t.tgisinternal
  ) then
    raise exception 'Admin pre-order capture trigger is missing; apply its capture migration before 017.';
  end if;
  if not exists (
    select 1
    from pg_trigger t
    where t.tgrelid = 'public.nextvo_verified_payments'::regclass
      and t.tgname = 'nextvo_mark_preorder_confirmed_trg'
      and not t.tgisinternal
  ) then
    raise exception 'Admin verified-payment confirmation trigger is missing; apply its capture migration before 017.';
  end if;
  if (select count(*) from information_schema.columns
      where table_schema = 'public' and table_name = 'products'
        and column_name in ('fulfilment_type','preorder_enabled','preorder_delivery_min_days','preorder_delivery_max_days','preorder_message')) <> 5 then
    raise exception 'Admin product pre-order columns are missing; apply its foundation migration first.';
  end if;
  -- The foundation migration initially required a status on every pre-order
  -- row. The capture migration replaces that with NULL = captured/unpaid.
  -- Do not proceed if an operator applied only the foundation or left the old
  -- constraint in place; otherwise the Admin capture insert would fail.
  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.nextvo_order_item_fulfilment'::regclass
      and c.conname = 'nextvo_order_item_fulfilment_status_required'
      and lower(pg_get_constraintdef(c.oid)) like '%fulfilment_type <> ''in_stock''%'
      and lower(pg_get_constraintdef(c.oid)) like '%status is null%'
      and lower(pg_get_constraintdef(c.oid)) not like '%status is not null%'
  ) then
    raise exception 'Admin capture migration must replace the old pre-order status constraint before 017.';
  end if;
end $$;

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

-- Preserve migration 010's payment/POD behavior, but never decrement physical
-- stock for a line captured as a pre-order. The snapshot is authoritative even
-- if the product is later converted back to in-stock before payment.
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
  v_order_count bigint;
  v_item record;
begin
  v_ref := btrim(coalesce(p_payment_reference, ''));
  if length(v_ref) = 0 then
    raise exception 'Payment reference is required.' using errcode = '22023';
  end if;

  -- Resolve one reference before finalizing any order. The existing unique
  -- indexes cover each column separately, so also reject a reference that is
  -- an initial reference on one order and a balance reference on another.
  perform pg_advisory_xact_lock(hashtext('paystack:' || v_ref));
  select count(*) into v_order_count
  from public.orders
  where payment_reference = v_ref or balance_payment_reference = v_ref;
  if v_order_count = 0 then
    raise exception 'Order not found for payment reference.' using errcode = 'P0002';
  end if;
  if v_order_count > 1 then
    raise exception 'Payment reference is ambiguous across orders.' using errcode = '22023';
  end if;

  select *
  into v_order
  from public.orders
  where payment_reference = v_ref or balance_payment_reference = v_ref
  for update;

  v_is_balance_payment := (v_order.balance_payment_reference is not null and v_order.balance_payment_reference = v_ref);
  if v_order.payment_reference = v_ref and v_is_balance_payment then
    raise exception 'Payment reference is ambiguous for this order.' using errcode = '22023';
  end if;

  -- Validate evidence before taking the idempotent early-return path. After a
  -- balance has settled, use its stable original remainder rather than the
  -- now-zero balance_due_ngn; before settlement, use the live balance due.
  if v_is_balance_payment then
    if coalesce(v_order.balance_due_ngn, 0) > 0 then
      v_expected_ngn := v_order.balance_due_ngn;
    else
      v_expected_ngn := greatest(
        v_order.total_amount_ngn - coalesce(v_order.commitment_fee_ngn, 0), 0
      );
    end if;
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

  -- A paid row with a remaining balance is not settled. Only the separately
  -- verified balance reference may clear it; an initial-payment retry must not
  -- report success or skip that balance. A fully settled row remains idempotent.
  if v_order.payment_status = 'paid' then
    if coalesce(v_order.balance_due_ngn, 0) <> 0 and not v_is_balance_payment then
      raise exception 'Paid order has an unresolved balance; reconcile the balance payment first.'
        using errcode = '22023';
    end if;
    if coalesce(v_order.balance_due_ngn, 0) = 0 then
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
    -- A verified balance reference on this inconsistent row continues to the
    -- balance settlement branch below; it never decrements stock again.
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

  -- Decrement stock only on the initial payment (never twice on Rider QR balance payment)
  if not v_is_balance_payment then
    for v_item in
      select
        oi.product_id,
        oi.variant_id,
        oi.quantity,
        exists (
          select 1
          from public.nextvo_order_item_fulfilment f
          where f.order_item_id = oi.id
            and f.order_id = oi.order_id
            and f.fulfilment_type = 'pre_order'
        ) as is_preorder
      from public.order_items oi
      where oi.order_id = v_order.id
      order by oi.product_id nulls last, oi.variant_id nulls last
    loop
      -- The purchase-time Admin snapshot, not the product's current type,
      -- decides whether physical stock should be reserved.
      if v_item.is_preorder then
        continue;
      end if;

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

revoke all on function public.finalize_paid_paystack_order(text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.finalize_paid_paystack_order(text, bigint, text)
  to service_role;

-- Admin's signed webhook can record a successful partial POD commitment before
-- the Storefront finalizes the order. Its original confirmation trigger would
-- treat any verified row as full payment, so replace that trigger function with
-- the same transition plus explicit order/reference/settlement checks. This does
-- not change the Admin tables or allow customers to write the ledger.
create or replace function public.nextvo_mark_preorder_confirmed()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_expected_ngn numeric(12,2);
  v_confirmed integer;
begin
  if new.status <> 'verified' or new.order_id is null or new.verified_at is null then
    return new;
  end if;

  -- Deliberately do not lock orders here. The Storefront RPC finalizes the order
  -- before writing; if the Admin webhook won that race, its later RPC retry
  -- re-fires this trigger after finalization. Avoiding an order-row lock also
  -- avoids lock inversion with the webhook's ledger upsert.
  select * into v_order from public.orders where id = new.order_id;
  if not found then
    return new;
  end if;

  if v_order.payment_status is distinct from 'paid'
     or coalesce(v_order.balance_due_ngn, 0) <> 0 then
    return new;
  end if;
  if upper(btrim(coalesce(new.currency_code, ''))) <>
     upper(btrim(coalesce(v_order.currency_code, 'NGN'))) then
    return new;
  end if;

  -- A ledger row must belong to one of this order's actual payment references.
  -- The initial POD commitment is not confirmation when a balance remains;
  -- only the separately issued balance reference can settle that remainder.
  if new.payment_reference = v_order.payment_reference then
    if coalesce(v_order.payment_plan, '') = 'pay_on_delivery'
       and coalesce(v_order.commitment_fee_ngn, 0) < coalesce(v_order.total_amount_ngn, 0) then
      return new;
    end if;
    v_expected_ngn := coalesce(v_order.total_amount_ngn, 0);
  elsif v_order.balance_payment_reference is not null
        and new.payment_reference = v_order.balance_payment_reference then
    if coalesce(v_order.payment_plan, '') <> 'pay_on_delivery' then
      return new;
    end if;
    v_expected_ngn := greatest(
      coalesce(v_order.total_amount_ngn, 0) - coalesce(v_order.commitment_fee_ngn, 0), 0
    );
  else
    return new;
  end if;

  if v_expected_ngn <= 0 or new.amount < v_expected_ngn then
    return new;
  end if;

  -- Preserve Admin's original transition: only untouched pre-order snapshots
  -- move to payment-confirmed, and every transition gets its real event row.
  with updated as (
    update public.nextvo_order_item_fulfilment
       set status = 'preorder_confirmed', updated_at = now()
     where order_id = new.order_id
       and fulfilment_type = 'pre_order'
       and status is null
    returning order_item_id
  ),
  logged as (
    insert into public.nextvo_order_fulfilment_events
      (order_id, order_item_id, event_type, to_status, detail, actor_kind)
    select new.order_id, updated.order_item_id, 'payment_confirmed', 'preorder_confirmed',
           jsonb_build_object(
             'provider', new.provider,
             'payment_reference', new.payment_reference,
             'amount', new.amount,
             'currency_code', new.currency_code,
             'verified_at', new.verified_at
           ),
           'system'
    from updated
    returning id
  )
  select count(*) into v_confirmed from logged;

  if v_confirmed is null then v_confirmed := 0; end if;
  return new;
end;
$$;

-- Record verified Paystack evidence for Admin's existing confirmation trigger.
-- This function is service-role-only. It is idempotent and deliberately does not
-- treat a partial pay-on-delivery commitment as full pre-order payment.
create or replace function public.record_verified_paystack_payment(
  p_payment_reference text,
  p_order_id uuid,
  p_amount_kobo bigint,
  p_currency text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_existing public.nextvo_verified_payments%rowtype;
  v_reference text := btrim(coalesce(p_payment_reference, ''));
  v_currency text := upper(btrim(coalesce(p_currency, '')));
  v_is_balance_payment boolean := false;
  v_expected_ngn numeric(12,2);
  v_expected_kobo bigint;
  v_order_count bigint;
begin
  if v_reference = '' or p_amount_kobo is null or p_amount_kobo <= 0 or v_currency = '' then
    raise exception 'Invalid verified Paystack payment details.' using errcode = '22023';
  end if;

  -- Serialize retries for the same provider/reference before reading the ledger.
  perform pg_advisory_xact_lock(hashtext('paystack:' || v_reference));

  -- Resolve the reference first, regardless of whether the caller supplied an
  -- order id. This both validates ownership and makes reconciliation of an
  -- Admin-written row safe: the reference can only be repaired onto its actual
  -- order, never onto an arbitrary caller-supplied order.
  select count(*) into v_order_count
  from public.orders
  where payment_reference = v_reference or balance_payment_reference = v_reference;
  if v_order_count = 0 then
    raise exception 'Verified payment order not found.' using errcode = 'P0002';
  end if;
  if v_order_count > 1 then
    raise exception 'Verified payment reference is ambiguous.' using errcode = '23505';
  end if;
  select * into v_order
  from public.orders
  where payment_reference = v_reference or balance_payment_reference = v_reference
  for update;
  if not found then
    raise exception 'Verified payment order not found.' using errcode = 'P0002';
  end if;
  if p_order_id is not null and v_order.id is distinct from p_order_id then
    raise exception 'Payment reference does not belong to this order.' using errcode = '22023';
  end if;
  if v_currency <> upper(btrim(coalesce(v_order.currency_code, 'NGN'))) then
    raise exception 'Verified payment currency does not match the order.' using errcode = '22023';
  end if;

  v_is_balance_payment := coalesce(v_order.balance_payment_reference = v_reference, false);
  if v_order.payment_reference = v_reference and v_is_balance_payment then
    raise exception 'Payment reference is ambiguous for this order.' using errcode = '22023';
  end if;

  -- Each reference has a stable expected amount, even after a later balance
  -- payment changes payment_status/balance_due. An initial POD reference always
  -- represents the commitment fee; only the separate balance reference can
  -- represent the remainder. The confirmation trigger applies the full-settlement
  -- guard, while this RPC preserves the verified partial evidence.
  if v_is_balance_payment then
    v_expected_ngn := greatest(
      v_order.total_amount_ngn - coalesce(v_order.commitment_fee_ngn, 0), 0
    );
  elsif coalesce(v_order.payment_plan, '') = 'pay_on_delivery'
        and coalesce(v_order.commitment_fee_ngn, 0) < v_order.total_amount_ngn then
    v_expected_ngn := coalesce(v_order.commitment_fee_ngn, 0);
  else
    v_expected_ngn := v_order.total_amount_ngn;
  end if;
  if v_expected_ngn <= 0 then
    return;
  end if;
  v_expected_kobo := round(v_expected_ngn * 100)::bigint;
  if p_amount_kobo < v_expected_kobo then
    raise exception 'Verified payment amount is below the required settlement amount.'
      using errcode = '22023';
  end if;

  -- The RPC is called after Paystack verification and finalization. A partial
  -- POD commitment may now be recorded as evidence, but not before finalization;
  -- full payments and final balances still require a fully settled order.
  if v_is_balance_payment then
    if v_order.payment_status is distinct from 'paid'
       or coalesce(v_order.balance_due_ngn, 0) <> 0 then
      return;
    end if;
  elsif coalesce(v_order.payment_plan, '') = 'pay_on_delivery'
        and coalesce(v_order.commitment_fee_ngn, 0) < v_order.total_amount_ngn then
    if v_order.payment_status not in ('commitment_paid', 'paid') then
      return;
    end if;
  elsif v_order.payment_status is distinct from 'paid'
        or coalesce(v_order.balance_due_ngn, 0) <> 0 then
    return;
  end if;

  select * into v_existing
  from public.nextvo_verified_payments
  where provider = 'paystack' and payment_reference = v_reference
  for update;

  if found then
    if v_existing.status = 'refunded' then
      -- A refund is later financial evidence; never overwrite it with a retry.
      raise exception 'Verified payment reference is refunded and cannot be retried.'
        using errcode = '23505';
    end if;
    -- The reference owner was resolved above. Admin's webhook may have written
    -- stale or incorrect evidence under the same unique key; a verified Paystack
    -- retry repairs that row without creating a duplicate or touching another
    -- order's reference. Preserve the original verification timestamp when one
    -- exists, and re-fire the guarded trigger for idempotent confirmation repair.
    update public.nextvo_verified_payments
    set order_id = v_order.id,
        amount = p_amount_kobo / 100.0,
        currency_code = v_currency,
        payment_method = 'Paystack',
        status = 'verified',
        verified_at = coalesce(v_existing.verified_at, now())
    where id = v_existing.id;
  else
    insert into public.nextvo_verified_payments (
      provider, payment_reference, order_id, amount, currency_code,
      payment_method, status, verified_at
    ) values (
      'paystack', v_reference, v_order.id, p_amount_kobo / 100.0, v_currency,
      'Paystack', 'verified', now()
    );
  end if;
end;
$$;
revoke all on function public.record_verified_paystack_payment(text, uuid, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_verified_paystack_payment(text, uuid, bigint, text)
  to service_role;

-- Safe customer projection. Ownership is checked in SQL; raw Admin event details,
-- supplier tracking URLs, and all private cost/profit columns are deliberately
-- excluded. Supplier numbers and Nigerian Speedaf tracking remain customer-facing.
create or replace function public.get_storefront_order_fulfilment(p_order_ids uuid[])
returns table (
  order_id uuid, order_item_id uuid, product_name text, variant_label text,
  fulfilment_type text, status text, delivery_min_days integer, delivery_max_days integer,
  preorder_message text, estimated_delivery_date date, actual_delivery_date date,
  supplier_tracking_number text,
  speedaf_tracking_number text, speedaf_tracking_url text,
  last_verified_tracking_update timestamptz, history jsonb
)
language sql
security definer
stable
set search_path = pg_catalog, public
as $$
  select
    o.id, f.order_item_id, oi.product_name, oi.variant_label,
    f.fulfilment_type, f.status, f.preorder_delivery_min_days, f.preorder_delivery_max_days,
    f.preorder_message, f.estimated_delivery_date, f.actual_delivery_date,
    f.supplier_tracking_number,
    f.speedaf_tracking_number, f.speedaf_tracking_url,
    f.last_verified_tracking_update,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_type', e.event_type,
        'status', coalesce(e.to_status, e.from_status),
        'at', e.created_at
      ) order by e.created_at)
      from public.nextvo_order_fulfilment_events e
      where e.order_item_id = f.order_item_id
    ), '[]'::jsonb)
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  join public.nextvo_order_item_fulfilment f
    on f.order_item_id = oi.id and f.order_id = o.id
  where o.id = any(coalesce(p_order_ids, '{}'::uuid[]))
    and o.user_id = auth.uid();
$$;
revoke all on function public.get_storefront_order_fulfilment(uuid[])
  from public, anon, authenticated;
grant execute on function public.get_storefront_order_fulfilment(uuid[]) to authenticated;

-- Reload PostgREST's schema cache after commit so the new RPCs and Admin columns
-- are visible to fresh order/payment probes immediately after deployment.
notify pgrst, 'reload schema';

commit;

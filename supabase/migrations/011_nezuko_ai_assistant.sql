-- 011: NEZUKO AI assistant — customer profiles, birthday credits, in-app messages,
--      and assistant settings. Safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Store settings for NEZUKO
-- ---------------------------------------------------------------------------
alter table public.store_settings
  add column if not exists ai_assistant_enabled boolean not null default true,
  add column if not exists ai_assistant_name text not null default 'NEZUKO',
  add column if not exists ai_profile_enabled boolean not null default true,
  add column if not exists ai_collect_birthday boolean not null default true,
  add column if not exists ai_birth_year_required boolean not null default false,
  add column if not exists ai_memory_days integer not null default 30
    check (ai_memory_days between 1 and 365),
  -- In-app only delivery. WhatsApp is deliberately not offered: no approved
  -- template category exists for marketing here, and the store's WhatsApp
  -- number must stay in good standing.
  add column if not exists ai_messages_channel text not null default 'in_app'
    check (ai_messages_channel = 'in_app'),
  add column if not exists ai_messages_enabled boolean not null default true,
  add column if not exists ai_messages_max_per_week integer not null default 2
    check (ai_messages_max_per_week between 0 and 14),
  add column if not exists ai_message_quiet_start_hour integer not null default 20
    check (ai_message_quiet_start_hour between 0 and 23),
  add column if not exists ai_message_quiet_end_hour integer not null default 8
    check (ai_message_quiet_end_hour between 0 and 23),
  add column if not exists ai_birthday_enabled boolean not null default true,
  add column if not exists ai_birthday_discount_ngn numeric(12,2) not null default 1000
    check (ai_birthday_discount_ngn >= 0),
  add column if not exists ai_birthday_min_order_ngn numeric(12,2) not null default 10000
    check (ai_birthday_min_order_ngn >= 0),
  add column if not exists ai_birthday_window_days integer not null default 7
    check (ai_birthday_window_days between 1 and 30),
  add column if not exists ai_faq_notes text not null default '',
  add column if not exists ai_monthly_budget_ngn numeric(12,2) not null default 15000
    check (ai_monthly_budget_ngn >= 0);

-- ---------------------------------------------------------------------------
-- 2. Customer profiles used by NEZUKO
-- ---------------------------------------------------------------------------
create table if not exists public.ai_customer_profiles (
  id uuid primary key default gen_random_uuid(),
  -- Anonymous, device-scoped id generated in the browser. Never a phone or email.
  device_token text not null unique check (device_token ~ '^[A-Za-z0-9_-]{16,80}$'),
  -- Links to a real account when the shopper is signed in. Never required.
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null default '' check (length(display_name) <= 60),
  -- Birthday stored as month + day. Year is optional and only used to pick
  -- age-appropriate product suggestions; it is never shown to staff.
  birth_day smallint check (birth_day between 1 and 31),
  birth_month smallint check (birth_month between 1 and 12),
  birth_year smallint check (birth_year between 1940 and 2020),
  age_band text check (age_band in ('under_18', '18_24', '25_34', '35_44', '45_plus', 'unspecified')),
  state_region text not null default '',
  city text not null default '',
  budget_band text check (budget_band in ('under_10k', '10k_30k', '30k_60k', '60k_plus', 'any')),
  interest_categories text[] not null default '{}',
  -- Explicit, timestamped marketing consent. Nothing is ever sent without it.
  marketing_consent boolean not null default false,
  marketing_consent_at timestamptz,
  last_active_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ai_customer_profiles_user_idx
  on public.ai_customer_profiles (user_id)
  where user_id is not null;

create index if not exists ai_customer_profiles_birthday_idx
  on public.ai_customer_profiles (birth_month, birth_day)
  where marketing_consent = true;

-- ---------------------------------------------------------------------------
-- 3. Chat transcripts (kept short, trimmed by retention policy)
-- ---------------------------------------------------------------------------
create table if not exists public.ai_chat_messages (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.ai_customer_profiles(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index if not exists ai_chat_messages_profile_idx
  on public.ai_chat_messages (profile_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 4. In-app messages (birthday, restock, price drop, win-back)
-- ---------------------------------------------------------------------------
create table if not exists public.ai_customer_messages (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.ai_customer_profiles(id) on delete cascade,
  kind text not null check (kind in ('birthday', 'restock', 'price_drop', 'win_back', 'promo')),
  title text not null check (length(title) between 1 and 120),
  body text not null check (length(body) between 1 and 600),
  -- Optional product suggestions rendered as cards inside the message.
  product_slugs text[] not null default '{}',
  cta_href text not null default '',
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists ai_customer_messages_profile_idx
  on public.ai_customer_messages (profile_id, created_at desc);

create index if not exists ai_customer_messages_unread_idx
  on public.ai_customer_messages (profile_id)
  where read_at is null;

-- ---------------------------------------------------------------------------
-- 5. Birthday credits (₦1,000 off, +-3 days around birthday, min order ₦10,000)
-- ---------------------------------------------------------------------------
create table if not exists public.customer_credits (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.ai_customer_profiles(id) on delete cascade,
  kind text not null default 'birthday' check (kind in ('birthday', 'goodwill')),
  amount_ngn numeric(12,2) not null check (amount_ngn > 0),
  min_order_ngn numeric(12,2) not null default 0 check (min_order_ngn >= 0),
  -- The credit is only usable on these calendar days.
  valid_from date not null,
  valid_until date not null,
  redeemed_order_id uuid references public.orders(id) on delete set null,
  redeemed_at timestamptz,
  created_at timestamptz not null default now(),
  check (valid_until >= valid_from)
);

-- One birthday credit per customer per year.
create unique index if not exists customer_credits_birthday_year_idx
  on public.customer_credits (profile_id, kind, valid_from)
  where kind = 'birthday';

create index if not exists customer_credits_profile_idx
  on public.customer_credits (profile_id, redeemed_at);

alter table public.orders
  add column if not exists discount_amount_ngn numeric(12,2) not null default 0
    check (discount_amount_ngn >= 0),
  add column if not exists discount_label text not null default '',
  add column if not exists discount_credit_id uuid references public.customer_credits(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 6. RLS — profiles, chats and messages are private to the service role.
--    The storefront reaches them only through its own API routes, so no
--    anon or authenticated write path exists at all.
-- ---------------------------------------------------------------------------
alter table public.ai_customer_profiles enable row level security;
alter table public.ai_chat_messages enable row level security;
alter table public.ai_customer_messages enable row level security;
alter table public.customer_credits enable row level security;

revoke all on public.ai_customer_profiles from anon, authenticated;
revoke all on public.ai_chat_messages from anon, authenticated;
revoke all on public.ai_customer_messages from anon, authenticated;
revoke all on public.customer_credits from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Mark a message read
-- ---------------------------------------------------------------------------
create or replace function public.mark_ai_message_read(p_profile_id uuid, p_message_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.ai_customer_messages
  set read_at = now()
  where id = p_message_id
    and profile_id = p_profile_id
    and read_at is null;
  return found;
end $$;

revoke all on function public.mark_ai_message_read(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_ai_message_read(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Claim an available birthday credit for an order subtotal
-- ---------------------------------------------------------------------------
create or replace function public.claim_birthday_credit(
  p_profile_id uuid,
  p_subtotal_ngn numeric
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_credit public.customer_credits%rowtype;
begin
  if p_profile_id is null or p_subtotal_ngn is null or p_subtotal_ngn <= 0 then
    return jsonb_build_object('applied', false);
  end if;

  select *
  into v_credit
  from public.customer_credits
  where profile_id = p_profile_id
    and redeemed_at is null
    and current_date between valid_from and valid_until
    and p_subtotal_ngn >= min_order_ngn
  order by amount_ngn desc, valid_until asc
  limit 1;

  if not found then
    return jsonb_build_object('applied', false);
  end if;

  return jsonb_build_object(
    'applied', true,
    'credit_id', v_credit.id,
    'amount_ngn', v_credit.amount_ngn,
    'kind', v_credit.kind
  );
end $$;

revoke all on function public.claim_birthday_credit(uuid, numeric) from public, anon, authenticated;
grant execute on function public.claim_birthday_credit(uuid, numeric) to service_role;

-- ---------------------------------------------------------------------------
-- 9. create_checkout_order: add optional birthday credit support.
--    Same signature as migration 010, plus p_profile_id (defaults to null),
--    so existing callers keep working unchanged.
-- ---------------------------------------------------------------------------
drop function if exists public.create_checkout_order(uuid, text, jsonb, jsonb);

create or replace function public.create_checkout_order(
  p_user_id uuid,
  p_customer_email text,
  p_delivery jsonb,
  p_items jsonb,
  p_profile_id uuid default null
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

revoke all on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 10. Redeem a credit for a placed order (called after order creation commits)
-- ---------------------------------------------------------------------------
create or replace function public.redeem_customer_credit(p_credit_id uuid, p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.customer_credits
  set redeemed_at = now(), redeemed_order_id = p_order_id
  where id = p_credit_id
    and redeemed_at is null;
  return found;
end $$;

revoke all on function public.redeem_customer_credit(uuid, uuid) from public, anon, authenticated;
grant execute on function public.redeem_customer_credit(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 11. Default settings row still intact; nothing to seed.
-- ---------------------------------------------------------------------------
update public.store_settings
set ai_assistant_name = coalesce(nullif(btrim(ai_assistant_name), ''), 'NEZUKO')
where id = 'default';

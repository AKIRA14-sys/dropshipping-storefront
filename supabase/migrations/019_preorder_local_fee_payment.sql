-- Migration 019: collect the deferred pre-order local delivery fee.
-- REVIEW AND APPLY MANUALLY; no SQL is executed by tests/application.
--
-- Prerequisites, applied in this order: Admin pre-order migrations
-- 20261217100000, 20261217110000, 20261217120000 (which provide nextvo_is_admin,
-- nextvo_order_item_fulfilment and nextvo_order_fulfilment_events), Storefront
-- migrations 010, 011, 017, then 018. This migration does not depend on 014.
--
-- Lifecycle (one fee per order, recorded in orders.preorder_local_delivery_fee_ngn):
--   pending    created when checkout records a deferred fee
--   requested  Admin requests payment once every pre-order item is at NEXTVO
--   paid       a Paystack payment is verified server-side for the exact amount
--   cancelled  Admin cancels before payment
--
-- Payment attempts are rows in preorder_local_fee_payments. Each has its own
-- unique reference. Only verified Paystack evidence can move the fee to paid.
-- A second verified payment for an already-paid fee is recorded as
-- duplicate_verified for refund review and never changes the fee again.
--
-- This migration does not modify the order finalizer, POD balance functions,
-- nextvo_verified_payments, or the five- and six-argument checkout functions.
-- The Admin ledger trigger never sees fee payments.
--
-- Rollback: drop the trigger, the three functions and the two tables. Do not
-- drop orders, order items, fulfilment rows, events or ledger history.

begin;

-- ---------------------------------------------------------------------------
-- 1. Fee records
-- ---------------------------------------------------------------------------
create table if not exists public.preorder_local_fee_requests (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  amount_ngn numeric(12,2) not null check (amount_ngn > 0),
  status text not null default 'pending'
    check (status in ('pending', 'requested', 'paid', 'cancelled')),
  requested_at timestamptz,
  requested_by uuid references auth.users(id) on delete set null,
  paid_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'requested' or requested_at is not null),
  check (status <> 'paid' or paid_at is not null),
  check (status <> 'cancelled' or cancelled_at is not null)
);

create table if not exists public.preorder_local_fee_payments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.preorder_local_fee_requests(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  payment_reference text not null unique
    check (payment_reference ~ '^nxvlf_[a-f0-9]{24}$'),
  amount_ngn numeric(12,2) not null check (amount_ngn > 0),
  status text not null default 'initialized'
    check (status in ('initialized', 'failed', 'verified', 'duplicate_verified')),
  authorization_url text,
  access_code text,
  initialized_at timestamptz not null default now(),
  failed_at timestamptz,
  verified_at timestamptz,
  check (status <> 'verified' or verified_at is not null),
  check (status <> 'duplicate_verified' or verified_at is not null)
);

-- At most one verified payment can ever settle a fee.
create unique index if not exists preorder_local_fee_one_verified_idx
  on public.preorder_local_fee_payments (request_id)
  where status = 'verified';

create index if not exists preorder_local_fee_payments_request_idx
  on public.preorder_local_fee_payments (request_id, initialized_at desc);

alter table public.preorder_local_fee_requests enable row level security;
alter table public.preorder_local_fee_payments enable row level security;

revoke all on public.preorder_local_fee_requests from public, anon, authenticated;
revoke all on public.preorder_local_fee_payments from public, anon, authenticated;
grant select, insert, update on public.preorder_local_fee_requests to service_role;
grant select, insert, update on public.preorder_local_fee_payments to service_role;

-- Admin reads through RLS. Authenticated customers receive a SELECT grant but no
-- policy admits them, so they see zero rows. The grant is needed because RLS alone
-- is not enough: without it Admin's authenticated session receives "permission denied".
grant select on public.preorder_local_fee_requests to authenticated;
-- Column grant: authorization_url and access_code are live payment-link secrets.
-- Admin's ledger view needs status and references, never these two columns.
grant select (
  id, request_id, order_id, payment_reference, amount_ngn, status,
  initialized_at, failed_at, verified_at
) on public.preorder_local_fee_payments to authenticated;

drop policy if exists "nextvo admins read preorder local fees" on public.preorder_local_fee_requests;
create policy "nextvo admins read preorder local fees" on public.preorder_local_fee_requests
  for select to authenticated using (public.nextvo_is_admin());

drop policy if exists "nextvo admins read preorder local fee payments" on public.preorder_local_fee_payments;
create policy "nextvo admins read preorder local fee payments" on public.preorder_local_fee_payments
  for select to authenticated using (public.nextvo_is_admin());

-- ---------------------------------------------------------------------------
-- 2. Create the pending fee record when checkout stores a deferred fee.
--    The fee amount itself is set only by create_checkout_order (018).
-- ---------------------------------------------------------------------------
create or replace function public.nextvo_ensure_preorder_local_fee_request()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if coalesce(new.preorder_local_delivery_fee_ngn, 0) > 0 then
    insert into public.preorder_local_fee_requests (order_id, amount_ngn)
    values (new.id, new.preorder_local_delivery_fee_ngn)
    on conflict (order_id) do update
      set amount_ngn = excluded.amount_ngn,
          updated_at = now()
      where public.preorder_local_fee_requests.status = 'pending';
  end if;
  return new;
end;
$$;

drop trigger if exists nextvo_orders_ensure_preorder_local_fee on public.orders;
create trigger nextvo_orders_ensure_preorder_local_fee
  after insert or update of preorder_local_delivery_fee_ngn on public.orders
  for each row execute function public.nextvo_ensure_preorder_local_fee_request();

-- ---------------------------------------------------------------------------
-- 3. Readiness: every pre-order item has reached NEXTVO in Nigeria.
--    Only Admin's arrived/local statuses count. Delivered and cancelled do not.
-- ---------------------------------------------------------------------------
create or replace function public.nextvo_preorder_order_ready_for_local_fee(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.nextvo_order_item_fulfilment f
    where f.order_id = p_order_id and f.fulfilment_type = 'pre_order'
  )
  and not exists (
    select 1
    from public.nextvo_order_item_fulfilment f
    where f.order_id = p_order_id
      and f.fulfilment_type = 'pre_order'
      and coalesce(f.status, '') not in ('arrived_in_nigeria', 'with_speedaf', 'out_for_delivery')
  );
$$;

-- ---------------------------------------------------------------------------
-- 4. Admin: request payment (confirmation enforced in SQL) and cancel.
-- ---------------------------------------------------------------------------
create or replace function public.nextvo_admin_request_preorder_local_fee(
  p_order_id uuid,
  p_confirm boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_req public.preorder_local_fee_requests%rowtype;
  v_actor uuid := auth.uid();
begin
  if not public.nextvo_is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_confirm is not true then
    raise exception 'Confirm the local delivery payment request before sending it.' using errcode = '22023';
  end if;

  select * into v_req
  from public.preorder_local_fee_requests
  where order_id = p_order_id
  for update;
  if not found then
    raise exception 'No deferred local delivery fee exists for this order.' using errcode = 'P0002';
  end if;
  if v_req.status = 'requested' then
    raise exception 'A payment request is already active for this fee.' using errcode = '23505';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This fee is % and cannot be requested.', v_req.status using errcode = '22023';
  end if;
  if not public.nextvo_preorder_order_ready_for_local_fee(p_order_id) then
    raise exception 'Pre-order items have not all reached NEXTVO in Nigeria yet.' using errcode = '22023';
  end if;

  update public.preorder_local_fee_requests
  set status = 'requested',
      requested_at = now(),
      requested_by = v_actor,
      updated_at = now()
  where id = v_req.id;

  insert into public.nextvo_order_fulfilment_events (
    order_id, order_item_id, event_type, detail, actor_id, actor_kind
  )
  select f.order_id, f.order_item_id, 'local_delivery_fee_requested',
         jsonb_build_object('feeRequestId', v_req.id, 'amountNgn', v_req.amount_ngn),
         v_actor, 'admin'
  from public.nextvo_order_item_fulfilment f
  where f.order_id = p_order_id and f.fulfilment_type = 'pre_order';

  return jsonb_build_object('feeRequestId', v_req.id, 'status', 'requested', 'amountNgn', v_req.amount_ngn);
end;
$$;

create or replace function public.nextvo_admin_cancel_preorder_local_fee(
  p_order_id uuid,
  p_confirm boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_req public.preorder_local_fee_requests%rowtype;
  v_actor uuid := auth.uid();
begin
  if not public.nextvo_is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_confirm is not true then
    raise exception 'Confirm the cancellation before saving it.' using errcode = '22023';
  end if;

  select * into v_req
  from public.preorder_local_fee_requests
  where order_id = p_order_id
  for update;
  if not found then
    raise exception 'No deferred local delivery fee exists for this order.' using errcode = 'P0002';
  end if;
  if v_req.status not in ('pending', 'requested') then
    raise exception 'This fee is % and cannot be cancelled.', v_req.status using errcode = '22023';
  end if;

  update public.preorder_local_fee_requests
  set status = 'cancelled', cancelled_at = now(), updated_at = now()
  where id = v_req.id;

  insert into public.nextvo_order_fulfilment_events (
    order_id, order_item_id, event_type, detail, actor_id, actor_kind
  )
  select f.order_id, f.order_item_id, 'local_delivery_fee_cancelled',
         jsonb_build_object('feeRequestId', v_req.id, 'amountNgn', v_req.amount_ngn),
         v_actor, 'admin'
  from public.nextvo_order_item_fulfilment f
  where f.order_id = p_order_id and f.fulfilment_type = 'pre_order';

  return jsonb_build_object('feeRequestId', v_req.id, 'status', 'cancelled');
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Customer: start or reuse a Paystack attempt for an owned, requested fee.
--    The amount is read from the database, never from the browser.
-- ---------------------------------------------------------------------------
create or replace function public.nextvo_begin_preorder_local_fee_payment(
  p_order_id uuid,
  p_user_id uuid,
  p_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_req public.preorder_local_fee_requests%rowtype;
  v_owner uuid;
  v_live public.preorder_local_fee_payments%rowtype;
begin
  select user_id into v_owner from public.orders where id = p_order_id;
  -- Same message for missing and not-owned orders: no existence oracle.
  if v_owner is null or v_owner is distinct from p_user_id then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;

  select * into v_req
  from public.preorder_local_fee_requests
  where order_id = p_order_id
  for update;
  if not found then
    raise exception 'No deferred local delivery fee exists for this order.' using errcode = 'P0002';
  end if;
  if v_req.status = 'paid' then
    raise exception 'This local delivery fee is already paid.' using errcode = '23505';
  end if;
  if v_req.status <> 'requested' then
    raise exception 'Payment is not open for this local delivery fee yet.' using errcode = '22023';
  end if;

  -- Reuse one live attempt so two concurrent taps cannot create two payable links.
  select * into v_live
  from public.preorder_local_fee_payments
  where request_id = v_req.id
    and status = 'initialized'
    and initialized_at > now() - interval '30 minutes'
  order by initialized_at desc
  limit 1;
  if found then
    if v_live.authorization_url is not null then
      return jsonb_build_object(
        'reuse', true,
        'reference', v_live.payment_reference,
        'amountNgn', v_live.amount_ngn,
        'authorizationUrl', v_live.authorization_url
      );
    end if;
    if v_live.initialized_at > now() - interval '2 minutes' then
      return jsonb_build_object('busy', true);
    end if;
    -- A stale attempt with no link is closed so it can never be paid unseen.
    update public.preorder_local_fee_payments
    set status = 'failed', failed_at = now()
    where id = v_live.id;
  end if;

  if p_reference is null or p_reference !~ '^nxvlf_[a-f0-9]{24}$' then
    raise exception 'Invalid payment reference.' using errcode = '22023';
  end if;

  insert into public.preorder_local_fee_payments (request_id, order_id, payment_reference, amount_ngn)
  values (v_req.id, p_order_id, p_reference, v_req.amount_ngn);

  return jsonb_build_object(
    'reuse', false,
    'reference', p_reference,
    'amountNgn', v_req.amount_ngn
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Server-side confirmation of a verified Paystack payment for a fee reference.
--    Called only after Paystack's verify API confirms success. Idempotent.
--    Returns kind = 'not_fee' for references that are not fee attempts, so the
--    webhook can continue with the existing order finalizer.
-- ---------------------------------------------------------------------------
create or replace function public.nextvo_confirm_preorder_local_fee_payment(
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
  v_att public.preorder_local_fee_payments%rowtype;
  v_req public.preorder_local_fee_requests%rowtype;
  v_expected_kobo bigint;
  v_item record;
begin
  if p_payment_reference is null or p_payment_reference !~ '^nxvlf_[a-f0-9]{24}$' then
    return jsonb_build_object('kind', 'not_fee');
  end if;

  perform pg_advisory_xact_lock(hashtext('preorder-fee:' || p_payment_reference));

  select * into v_att
  from public.preorder_local_fee_payments
  where payment_reference = p_payment_reference
  for update;
  if not found then
    return jsonb_build_object('kind', 'not_fee');
  end if;

  if upper(btrim(coalesce(p_currency, ''))) <> 'NGN' then
    raise exception 'Verified fee payment currency is not NGN.' using errcode = '22023';
  end if;

  select * into v_req
  from public.preorder_local_fee_requests
  where id = v_att.request_id
  for update;

  v_expected_kobo := round(v_att.amount_ngn * 100)::bigint;
  if p_amount_kobo is null or p_amount_kobo <> v_expected_kobo then
    raise exception 'Verified fee payment amount does not match the required fee.' using errcode = '22023';
  end if;

  -- Replayed webhook or return verification for an attempt already settled.
  if v_att.status in ('verified', 'duplicate_verified') then
    return jsonb_build_object('kind', 'fee', 'result', 'already_recorded', 'feeStatus', v_req.status);
  end if;

  -- A second verified payment for a fee that is already paid is kept as evidence
  -- and flagged for refund review. It never changes the fee.
  if v_req.status = 'paid' then
    update public.preorder_local_fee_payments
    set status = 'duplicate_verified', verified_at = now()
    where id = v_att.id;

    insert into public.nextvo_order_fulfilment_events (
      order_id, order_item_id, event_type, detail, actor_kind
    )
    select f.order_id, f.order_item_id, 'local_delivery_fee_duplicate_payment',
           jsonb_build_object('paymentReference', p_payment_reference, 'amountNgn', v_att.amount_ngn),
           'system'
    from public.nextvo_order_item_fulfilment f
    where f.order_id = v_att.order_id and f.fulfilment_type = 'pre_order';

    return jsonb_build_object('kind', 'fee', 'result', 'duplicate_review', 'feeStatus', 'paid');
  end if;

  -- Settle. A payment verified after cancellation is still real money, so the fee
  -- becomes paid and Admin receives an event to review. Attempts can be failed
  -- and later verified by webhook, so the attempt status is not a gate.
  update public.preorder_local_fee_payments
  set status = 'verified', verified_at = now(), failed_at = null
  where id = v_att.id;

  update public.preorder_local_fee_requests
  set status = 'paid',
      paid_at = now(),
      updated_at = now()
  where id = v_req.id;

  for v_item in
    select f.order_id, f.order_item_id
    from public.nextvo_order_item_fulfilment f
    where f.order_id = v_att.order_id and f.fulfilment_type = 'pre_order'
  loop
    insert into public.nextvo_order_fulfilment_events (
      order_id, order_item_id, event_type, detail, actor_kind
    ) values (
      v_item.order_id, v_item.order_item_id,
      case when v_req.status = 'cancelled' then 'local_delivery_fee_paid_after_cancel' else 'local_delivery_fee_paid' end,
      jsonb_build_object('paymentReference', p_payment_reference, 'amountNgn', v_att.amount_ngn),
      'system'
    );
  end loop;

  return jsonb_build_object('kind', 'fee', 'result', 'paid', 'feeStatus', 'paid');
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Pay on Delivery bypass guard. Checkout (018) appends a
--    customer_preorder_acknowledged event for every pre-order line. A cart whose
--    order is pay_on_delivery must never reach that point, so the whole checkout
--    transaction is refused, regardless of which caller invoked it.
-- ---------------------------------------------------------------------------
create or replace function public.nextvo_guard_preorder_pod_bypass()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.event_type = 'customer_preorder_acknowledged' and exists (
    select 1
    from public.orders o
    where o.id = new.order_id and o.payment_plan = 'pay_on_delivery'
  ) then
    raise exception 'Pay on Delivery is not available for Pre-Order items. Pay the product price now.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists nextvo_guard_preorder_pod_bypass on public.nextvo_order_fulfilment_events;
create trigger nextvo_guard_preorder_pod_bypass
  before insert on public.nextvo_order_fulfilment_events
  for each row execute function public.nextvo_guard_preorder_pod_bypass();

revoke all on function public.nextvo_guard_preorder_pod_bypass() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Grants. Customer/Admin code paths use service_role or the Admin's
--    authenticated session through the nextvo_is_admin() gate above.
-- ---------------------------------------------------------------------------
revoke all on function public.nextvo_ensure_preorder_local_fee_request() from public, anon, authenticated;
-- Readiness is an internal check used by the Admin RPC (security definer). It is not
-- granted to customers, who could otherwise probe any order's fulfilment state.
revoke all on function public.nextvo_preorder_order_ready_for_local_fee(uuid) from public, anon, authenticated;
grant execute on function public.nextvo_preorder_order_ready_for_local_fee(uuid) to service_role;

revoke all on function public.nextvo_admin_request_preorder_local_fee(uuid, boolean) from public, anon;
grant execute on function public.nextvo_admin_request_preorder_local_fee(uuid, boolean) to authenticated, service_role;
revoke all on function public.nextvo_admin_cancel_preorder_local_fee(uuid, boolean) from public, anon;
grant execute on function public.nextvo_admin_cancel_preorder_local_fee(uuid, boolean) to authenticated, service_role;

revoke all on function public.nextvo_begin_preorder_local_fee_payment(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.nextvo_begin_preorder_local_fee_payment(uuid, uuid, text) to service_role;
revoke all on function public.nextvo_confirm_preorder_local_fee_payment(text, bigint, text) from public, anon, authenticated;
grant execute on function public.nextvo_confirm_preorder_local_fee_payment(text, bigint, text) to service_role;

commit;

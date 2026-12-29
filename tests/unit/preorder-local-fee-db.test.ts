/**
 * Executes migration 019 against an in-memory PostgreSQL (PGlite) with a minimal
 * stub of the tables it depends on. This validates the real SQL behaviour of the
 * deferred fee lifecycle. It does not replace staging validation of the full
 * Admin + Storefront schema, roles, and Supabase auth.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const MIGRATION = path.join(process.cwd(), "supabase/migrations/019_preorder_local_fee_payment.sql");

const STUB_SCHEMA = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid());
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

  create function public.nextvo_is_admin() returns boolean language sql stable
    as $$ select coalesce(current_setting('app.is_admin', true), '') = 'true' $$;

  create table public.orders (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    status text not null default 'confirmed',
    payment_plan text not null default 'pay_now',
    total_amount_ngn numeric(12,2) not null default 0,
    preorder_local_delivery_fee_ngn numeric(12,2) not null default 0
  );
  create table public.order_items (
    id uuid primary key default gen_random_uuid(),
    order_id uuid not null references public.orders(id)
  );
  create table public.nextvo_order_item_fulfilment (
    order_item_id uuid primary key references public.order_items(id),
    order_id uuid not null references public.orders(id),
    fulfilment_type text not null default 'in_stock',
    status text
  );
  create table public.nextvo_order_fulfilment_events (
    id uuid primary key default gen_random_uuid(),
    order_id uuid not null references public.orders(id) on delete cascade,
    order_item_id uuid references public.order_items(id) on delete cascade,
    event_type text not null,
    detail jsonb not null default '{}'::jsonb,
    actor_id uuid references auth.users(id) on delete set null,
    actor_kind text not null default 'admin',
    created_at timestamptz not null default now()
  );
`;

const CUSTOMER = "11111111-1111-4111-8111-111111111111";
const OTHER_CUSTOMER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const REF_A = "nxvlf_aaaaaaaaaaaaaaaaaaaaaaaa";
const REF_B = "nxvlf_bbbbbbbbbbbbbbbbbbbbbbbb";
const REF_C = "nxvlf_cccccccccccccccccccccccc";
const REF_D = "nxvlf_dddddddddddddddddddddddd";

describe("migration 019 deferred local delivery fee lifecycle (PGlite)", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(STUB_SCHEMA);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await db.query("insert into auth.users (id) values ($1), ($2), ($3)", [CUSTOMER, OTHER_CUSTOMER, ADMIN]);
  });

  async function asSession(userId: string | null, isAdmin = false) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('app.is_admin', $2, false)", [
      userId ?? "",
      isAdmin ? "true" : "false",
    ]);
  }

  async function newOrder(fee: number, owner = CUSTOMER) {
    const r = await db.query<{ id: string }>(
      "insert into public.orders (user_id, total_amount_ngn, preorder_local_delivery_fee_ngn) values ($1, 50000, $2) returning id",
      [owner, fee],
    );
    return r.rows[0].id;
  }

  async function addItem(orderId: string, type: "in_stock" | "pre_order", status: string | null) {
    const item = await db.query<{ id: string }>(
      "insert into public.order_items (order_id) values ($1) returning id",
      [orderId],
    );
    await db.query(
      "insert into public.nextvo_order_item_fulfilment (order_item_id, order_id, fulfilment_type, status) values ($1, $2, $3, $4)",
      [item.rows[0].id, orderId, type, status],
    );
    return item.rows[0].id;
  }

  async function setItemStatus(orderId: string, status: string) {
    await db.query(
      "update public.nextvo_order_item_fulfilment set status = $2 where order_id = $1 and fulfilment_type = 'pre_order'",
      [orderId, status],
    );
  }

  async function feeRow(orderId: string) {
    const r = await db.query<{ status: string; amount_ngn: string; paid_at: string | null }>(
      "select status, amount_ngn, paid_at from public.preorder_local_fee_requests where order_id = $1",
      [orderId],
    );
    return r.rows[0] ?? null;
  }

  async function eventCount(orderId: string, eventType: string) {
    const r = await db.query<{ n: string }>(
      "select count(*)::text as n from public.nextvo_order_fulfilment_events where order_id = $1 and event_type = $2",
      [orderId, eventType],
    );
    return Number(r.rows[0].n);
  }

  async function confirm(reference: string, amountKobo: number, currency = "NGN") {
    await asSession(null);
    const r = await db.query<{ result: unknown }>(
      "select public.nextvo_confirm_preorder_local_fee_payment($1, $2, $3) as result",
      [reference, amountKobo, currency],
    );
    return r.rows[0].result as Record<string, unknown>;
  }

  /** Common setup: a pre-order order with a 1,500 deferred fee, pending, not yet at NEXTVO. */
  async function pendingPreorderOrder(owner = CUSTOMER) {
    const orderId = await newOrder(1500, owner);
    await addItem(orderId, "pre_order", "in_transit_from_china");
    return orderId;
  }

  it("creates a pending fee only when checkout stores a positive deferred fee", async () => {
    const inStock = await newOrder(0);
    expect(await feeRow(inStock)).toBeNull();

    const preorder = await newOrder(2500);
    expect(await feeRow(preorder)).toMatchObject({ status: "pending", amount_ngn: "2500.00" });
  });

  it("refuses an Admin request for a non-admin session", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(CUSTOMER, false);
    await expect(
      db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]),
    ).rejects.toThrow(/Admin access required/);
  });

  it("refuses a request without explicit confirmation", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await expect(
      db.query("select public.nextvo_admin_request_preorder_local_fee($1, false)", [orderId]),
    ).rejects.toThrow(/Confirm the local delivery payment request/);
  });

  it("refuses a request before every pre-order item has reached NEXTVO", async () => {
    const orderId = await pendingPreorderOrder();
    await asSession(ADMIN, true);
    await expect(
      db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]),
    ).rejects.toThrow(/not all reached NEXTVO/);
    expect((await feeRow(orderId))?.status).toBe("pending");
  });

  it("refuses a request when one of two pre-order items is still overseas", async () => {
    const orderId = await newOrder(1500);
    await addItem(orderId, "pre_order", "arrived_in_nigeria");
    await addItem(orderId, "pre_order", "in_transit_from_china");
    await asSession(ADMIN, true);
    await expect(
      db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]),
    ).rejects.toThrow(/not all reached NEXTVO/);
  });

  it("lets Admin request payment once fulfilment is ready, and records the event", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    const result = await db.query<{ r: Record<string, unknown> }>(
      "select public.nextvo_admin_request_preorder_local_fee($1, true) as r",
      [orderId],
    );
    expect(result.rows[0].r).toMatchObject({ status: "requested", amountNgn: 1500 });
    expect(await feeRow(orderId)).toMatchObject({ status: "requested" });
    expect(await eventCount(orderId, "local_delivery_fee_requested")).toBe(1);
  });

  it("prevents a duplicate active payment request for the same fee", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await expect(
      db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]),
    ).rejects.toThrow(/already active/);
    expect(await eventCount(orderId, "local_delivery_fee_requested")).toBe(1);
  });

  it("does not let a customer start payment for another customer's order", async () => {
    const orderId = await pendingPreorderOrder(CUSTOMER);
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    await expect(
      db.query("select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)", [orderId, OTHER_CUSTOMER, REF_A]),
    ).rejects.toThrow(/Order not found/);
  });

  it("rejects a malformed payment reference before creating an attempt", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    await expect(
      db.query("select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)", [orderId, CUSTOMER, "not-a-ref"]),
    ).rejects.toThrow(/Invalid payment reference/);
  });

  it("creates one server-amount attempt and reuses it while its link is live", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);

    const first = await db.query<{ r: Record<string, unknown> }>(
      "select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3) as r",
      [orderId, CUSTOMER, REF_A],
    );
    expect(first.rows[0].r).toMatchObject({ reuse: false, reference: REF_A, amountNgn: 1500 });

    // Until the route stores the Paystack link, a concurrent tap is told to wait.
    const busy = await db.query<{ r: Record<string, unknown> }>(
      "select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3) as r",
      [orderId, CUSTOMER, REF_B],
    );
    expect(busy.rows[0].r).toEqual({ busy: true });

    await db.query(
      "update public.preorder_local_fee_payments set authorization_url = 'https://checkout.paystack.com/abc' where payment_reference = $1",
      [REF_A],
    );
    const reused = await db.query<{ r: Record<string, unknown> }>(
      "select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3) as r",
      [orderId, CUSTOMER, REF_B],
    );
    expect(reused.rows[0].r).toMatchObject({
      reuse: true,
      reference: REF_A,
      authorizationUrl: "https://checkout.paystack.com/abc",
    });
  });

  it("settles a verified payment exactly once, leaves the order status alone, and survives webhook replay", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    await db.query("select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)", [orderId, CUSTOMER, REF_C]);

    const wrongAmount = await confirm(REF_C, 149900).catch((e: Error) => e.message);
    expect(String(wrongAmount)).toMatch(/does not match the required fee/);
    expect((await feeRow(orderId))?.status).toBe("requested");

    expect(await confirm(REF_C, 150000)).toMatchObject({ kind: "fee", result: "paid", feeStatus: "paid" });
    expect(await feeRow(orderId)).toMatchObject({ status: "paid" });
    expect(await eventCount(orderId, "local_delivery_fee_paid")).toBe(1);

    // Webhook replay and the customer's return verification both hit the same attempt.
    expect(await confirm(REF_C, 150000)).toMatchObject({ kind: "fee", result: "already_recorded" });
    expect(await eventCount(orderId, "local_delivery_fee_paid")).toBe(1);

    const order = await db.query<{ status: string; total_amount_ngn: string }>(
      "select status, total_amount_ngn from public.orders where id = $1",
      [orderId],
    );
    expect(order.rows[0]).toEqual({ status: "confirmed", total_amount_ngn: "50000.00" });
  });

  it("records a second verified payment for an already-paid fee as duplicate review", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    const first = "nxvlf_eeeeeeeeeeeeeeeeeeeeeeee";
    await db.query("select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)", [orderId, CUSTOMER, first]);
    // A stale attempt from an older tab, created before the first was paid.
    await db.query(
      "insert into public.preorder_local_fee_payments (request_id, order_id, payment_reference, amount_ngn) select request_id, order_id, $2, amount_ngn from public.preorder_local_fee_payments where payment_reference = $1",
      [first, REF_D],
    );
    await confirm(first, 150000);
    expect(await confirm(REF_D, 150000)).toMatchObject({ kind: "fee", result: "duplicate_review", feeStatus: "paid" });
    expect(await feeRow(orderId)).toMatchObject({ status: "paid" });
    expect(await eventCount(orderId, "local_delivery_fee_duplicate_payment")).toBe(1);
  });

  it("allows a safe retry after a failed attempt", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    await db.query(
      "select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)",
      [orderId, CUSTOMER, "nxvlf_111111111111111111111111"],
    );
    await db.query(
      "update public.preorder_local_fee_payments set authorization_url = 'https://checkout.paystack.com/fail', failed_at = null where payment_reference = 'nxvlf_111111111111111111111111'",
    );
    // Paystack reports charge.failed for the first attempt.
    await db.query(
      "update public.preorder_local_fee_payments set status = 'failed', failed_at = now() where payment_reference = 'nxvlf_111111111111111111111111' and status = 'initialized'",
    );
    const retry = await db.query<{ r: Record<string, unknown> }>(
      "select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3) as r",
      [orderId, CUSTOMER, "nxvlf_222222222222222222222222"],
    );
    expect(retry.rows[0].r).toMatchObject({ reuse: false, reference: "nxvlf_222222222222222222222222" });
    expect(await confirm("nxvlf_222222222222222222222222", 150000)).toMatchObject({ result: "paid" });
  });

  it("closes an abandoned attempt that never received a link, then issues a new one", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    await db.query("select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)", [
      orderId,
      CUSTOMER,
      "nxvlf_333333333333333333333333",
    ]);
    // The customer's attempt is older than the 2-minute init window and has no link.
    await db.query(
      "update public.preorder_local_fee_payments set initialized_at = now() - interval '3 minutes' where payment_reference = 'nxvlf_333333333333333333333333'",
    );
    const retry = await db.query<{ r: Record<string, unknown> }>(
      "select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3) as r",
      [orderId, CUSTOMER, "nxvlf_444444444444444444444444"],
    );
    expect(retry.rows[0].r).toMatchObject({ reuse: false, reference: "nxvlf_444444444444444444444444" });
    const old = await db.query<{ status: string }>(
      "select status from public.preorder_local_fee_payments where payment_reference = 'nxvlf_333333333333333333333333'",
    );
    expect(old.rows[0].status).toBe("failed");
  });

  it("treats an unknown reference as not a fee so the order finalizer can handle it", async () => {
    expect(await confirm("nxvlf_ffffffffffffffffffffffff", 150000)).toEqual({ kind: "not_fee" });
    expect(await confirm("nxv_order_reference_123", 150000)).toEqual({ kind: "not_fee" });
  });

  it("rejects a verified payment in a non-NGN currency", async () => {
    await expect(confirm(REF_C, 150000, "USD")).rejects.toThrow(/not NGN/);
  });

  it("never lets a cancelled fee be requested or paid through the customer path", async () => {
    const orderId = await pendingPreorderOrder();
    await asSession(ADMIN, true);
    await expect(
      db.query("select public.nextvo_admin_cancel_preorder_local_fee($1, false)", [orderId]),
    ).rejects.toThrow(/Confirm the cancellation/);
    await db.query("select public.nextvo_admin_cancel_preorder_local_fee($1, true)", [orderId]);
    expect(await feeRow(orderId)).toMatchObject({ status: "cancelled" });

    await setItemStatus(orderId, "arrived_in_nigeria");
    await expect(
      db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]),
    ).rejects.toThrow(/cannot be requested/);
  });

  it("refuses to cancel a fee that has already been paid", async () => {
    const orderId = await pendingPreorderOrder();
    await setItemStatus(orderId, "arrived_in_nigeria");
    await asSession(ADMIN, true);
    await db.query("select public.nextvo_admin_request_preorder_local_fee($1, true)", [orderId]);
    await asSession(null);
    await db.query("select public.nextvo_begin_preorder_local_fee_payment($1, $2, $3)", [orderId, CUSTOMER, REF_B]);
    await confirm(REF_B, 150000);
    await asSession(ADMIN, true);
    await expect(
      db.query("select public.nextvo_admin_cancel_preorder_local_fee($1, true)", [orderId]),
    ).rejects.toThrow(/cannot be cancelled/);
  });

  it("lets a customer read zero fee rows and never the payment-link secrets", async () => {
    await db.query("set role authenticated");
    await asSession(CUSTOMER, false);
    try {
      // RLS admits only Admin, so a customer sees no rows rather than another order's fee.
      const rows = await db.query("select * from public.preorder_local_fee_requests");
      expect(rows.rows).toHaveLength(0);
      // Live payment-link secrets are not granted to authenticated at all.
      await expect(
        db.query("select authorization_url from public.preorder_local_fee_payments"),
      ).rejects.toThrow(/permission denied/);
      await expect(db.query("select access_code from public.preorder_local_fee_payments")).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.query("reset role");
    }
  });

  it("denies anonymous access to the fee tables", async () => {
    await db.query("set role anon");
    try {
      await expect(db.query("select * from public.preorder_local_fee_requests")).rejects.toThrow(/permission denied/);
    } finally {
      await db.query("reset role");
    }
  });
});

describe("migration sequence guards for the deferred fee", () => {
  const read = (name: string) => readFileSync(path.join(process.cwd(), "supabase/migrations", name), "utf8");

  it("does not redefine checkout, finalizer, or verified-ledger functions", () => {
    const sql = read("019_preorder_local_fee_payment.sql");
    expect(sql).not.toMatch(/function public\.create_checkout_order/);
    expect(sql).not.toMatch(/function public\.finalize_paid_paystack_order/);
    expect(sql).not.toMatch(/function public\.record_verified_paystack_payment/);
    expect(sql).not.toMatch(/(insert into|update) public\.nextvo_verified_payments/);
  });

  it("keeps both checkout signatures in migration 018 and the 017 safeguards in place", () => {
    const m18 = read("018_preorder_local_fee_timing.sql");
    expect(m18).toMatch(/create or replace function public\.create_checkout_order\(\s*p_user_id uuid,\s*p_customer_email text,\s*p_delivery jsonb,\s*p_items jsonb,\s*p_profile_id uuid,\s*p_pre_order jsonb/);
    expect(m18).toMatch(/create or replace function public\.create_checkout_order\(\s*p_user_id uuid, p_customer_email text, p_delivery jsonb, p_items jsonb, p_profile_id uuid default null/);
    const m17 = read("017_preorder_storefront_admin_adapter.sql");
    expect(m17).toMatch(/create or replace function public\.finalize_paid_paystack_order/);
  });

  it("migration 019 depends only on the prerequisites it names", () => {
    const sql = read("019_preorder_local_fee_payment.sql");
    expect(sql).not.toMatch(/014_/);
    expect(sql).toMatch(/Prerequisites, applied in this order/);
  });
});

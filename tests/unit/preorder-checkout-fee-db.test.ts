/**
 * Runs migrations 018 (checkout function) and 019 against an in-memory
 * PostgreSQL with stub tables for the objects the checkout reads. The stubs mirror
 * only the columns and behaviour the function uses, including Admin's capture
 * trigger, which creates a snapshot for pre-order items only.
 *
 * This verifies the fee arithmetic and the pay-on-delivery guard in SQL. It does
 * not replace staging validation against the real Admin and Storefront schema.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { buildPreOrderAckText } from "@/lib/preorder-contract";

const MIGRATIONS = path.join(process.cwd(), "supabase/migrations");
const readMigration = (name: string) => readFileSync(path.join(MIGRATIONS, name), "utf8");

const STUB = `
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

  create function public.gen_random_bytes(int) returns bytea language sql volatile
    as $$ select decode(md5(random()::text) || md5(random()::text), 'hex') $$;
  create function public.normalize_ng_state(text) returns text language sql immutable
    as $$ select lower(btrim($1)) $$;
  create function public.get_confirmed_order_count() returns integer language sql stable
    as $$ select 0 $$;

  create table public.store_settings (
    id text primary key,
    pod_enabled boolean not null default true,
    pod_coverage text not null default 'ibadan_only',
    commitment_fee_ibadan_ngn numeric(12,2) not null default 1500,
    commitment_fee_outside_ngn numeric(12,2) not null default 2000,
    ibadan_delivery_fee_ngn numeric(12,2) not null default 1500,
    first_orders_promo_enabled boolean not null default false,
    first_orders_promo_limit integer not null default 20,
    first_orders_free_ibadan_delivery boolean not null default false,
    first_orders_gift_label text not null default ''
  );
  insert into public.store_settings (id) values ('default');

  create table public.shipping_zones (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    country_code text not null default 'NG',
    states text[] not null default '{}',
    is_fallback boolean not null default false,
    active boolean not null default true,
    fee_ngn numeric(12,2) not null,
    free_shipping_threshold_ngn numeric(12,2),
    display_order integer not null default 0,
    created_at timestamptz not null default now()
  );

  create table public.categories (id uuid primary key default gen_random_uuid(), active boolean not null default true);
  create table public.products (
    id uuid primary key default gen_random_uuid(),
    name text not null default 'Item',
    price_ngn numeric(12,2) not null,
    currency_code text not null default 'NGN',
    stock_quantity integer not null default 0,
    active boolean not null default true,
    category_id uuid references public.categories(id),
    fulfilment_type text not null default 'in_stock',
    preorder_enabled boolean not null default false,
    preorder_delivery_min_days integer,
    preorder_delivery_max_days integer,
    preorder_message text
  );
  create table public.product_variants (
    id uuid primary key default gen_random_uuid(),
    product_id uuid not null references public.products(id),
    label text,
    sku text,
    price_ngn numeric(12,2),
    stock_quantity integer not null default 0,
    active boolean not null default true
  );

  create table public.test_birthday_credits (id uuid primary key default gen_random_uuid(), amount_ngn numeric(12,2) not null);
  create function public.claim_birthday_credit(p_profile_id uuid, p_subtotal numeric) returns jsonb
    language sql volatile
    as $$ select coalesce(
      (select jsonb_build_object('applied', true, 'credit_id', id, 'amount_ngn', amount_ngn)
         from public.test_birthday_credits limit 1),
      '{"applied": false}'::jsonb) $$;

  create table public.orders (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    tracking_code text, customer_name text, customer_email text, customer_phone text,
    delivery_address text, delivery_city text, delivery_state text, delivery_postal_code text,
    delivery_country_code text, delivery_note text, shipping_zone_id uuid, shipping_zone_name text,
    status text, payment_status text, payment_provider text, payment_reference text unique,
    currency_code text, payment_plan text, balance_payment_token text, delivery_pin text,
    request_test_video boolean, promo_free_delivery_applied boolean, promo_gift_label text,
    subtotal_amount_ngn numeric(12,2), shipping_fee_ngn numeric(12,2), discount_amount_ngn numeric(12,2),
    discount_label text, discount_credit_id uuid, total_amount_ngn numeric(12,2),
    commitment_fee_ngn numeric(12,2), balance_due_ngn numeric(12,2),
    preorder_local_delivery_fee_ngn numeric(12,2) not null default 0,
    paystack_access_code text, balance_payment_reference text, customer_email_norm text
  );
  create table public.order_items (
    id uuid primary key default gen_random_uuid(),
    order_id uuid not null references public.orders(id) on delete cascade,
    product_id uuid references public.products(id),
    variant_id uuid references public.product_variants(id),
    product_name text, variant_label text, sku text,
    unit_price_ngn numeric(12,2), quantity integer, line_total_ngn numeric(12,2), currency_code text
  );

  create table public.nextvo_order_item_fulfilment (
    order_item_id uuid primary key references public.order_items(id) on delete cascade,
    order_id uuid not null references public.orders(id) on delete cascade,
    fulfilment_type text not null,
    status text,
    preorder_delivery_min_days integer,
    preorder_delivery_max_days integer,
    preorder_message text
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

  -- Admin's capture trigger: a snapshot exists only for pre-order items.
  create function public.stub_capture_preorder_snapshot() returns trigger language plpgsql as $$
  begin
    insert into public.nextvo_order_item_fulfilment (
      order_item_id, order_id, fulfilment_type, status,
      preorder_delivery_min_days, preorder_delivery_max_days, preorder_message)
    select new.id, new.order_id, p.fulfilment_type, 'preorder_confirmed',
           p.preorder_delivery_min_days, p.preorder_delivery_max_days, p.preorder_message
    from public.products p
    where p.id = new.product_id and p.fulfilment_type = 'pre_order';
    return new;
  end $$;
  create trigger stub_capture_after_insert after insert on public.order_items
    for each row execute function public.stub_capture_preorder_snapshot();
`;

const LAGOS_ZONE = "Lagos";
const OYO_ZONE = "Oyo";

describe("checkout fee arithmetic and pay-on-delivery guard (migrations 018-019, PGlite)", () => {
  let db: PGlite;
  let categoryId: string;
  let lagosZoneId: string;
  let oyoZoneId: string;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(STUB);
    // 017's preflight requires Admin's payment ledger and capture objects, which this
    // stub does not model. 018 redefines the checkout functions itself, so it is run
    // directly. 017's safeguards are covered by tests/unit/preorder-migration-017.test.ts.
    await db.exec(readMigration("018_preorder_local_fee_timing.sql"));
    await db.exec(readMigration("019_preorder_local_fee_payment.sql"));

    const cat = await db.query<{ id: string }>("insert into public.categories default values returning id");
    categoryId = cat.rows[0].id;
    // Shipping: Lagos fee 3000 (free over 50,000); Oyo zone fee 3000 with Ibadan
    // overridden by store_settings.ibadan_delivery_fee_ngn = 1500.
    lagosZoneId = (await db.query<{ id: string }>(
      "insert into public.shipping_zones (name, states, fee_ngn, free_shipping_threshold_ngn, display_order) values ('Lagos', $1, 3000, 50000, 1) returning id",
      [[LAGOS_ZONE]],
    )).rows[0].id;
    oyoZoneId = (await db.query<{ id: string }>(
      "insert into public.shipping_zones (name, states, fee_ngn, free_shipping_threshold_ngn, display_order) values ('Oyo', $1, 3000, 50000, 2) returning id",
      [[OYO_ZONE]],
    )).rows[0].id;
    // Fallback so unmatched states still resolve.
    await db.query(
      "insert into public.shipping_zones (name, states, fee_ngn, is_fallback, display_order) values ('Nationwide', '{}', 4000, true, 99)",
    );
    void lagosZoneId;
    void oyoZoneId;
  });

  async function user() {
    return (await db.query<{ id: string }>("insert into auth.users default values returning id")).rows[0].id;
  }

  async function product(opts: {
    type: "in_stock" | "pre_order";
    price: number;
    min?: number;
    max?: number;
  }) {
    const r = await db.query<{ id: string }>(
      `insert into public.products (name, price_ngn, category_id, fulfilment_type, preorder_enabled,
         preorder_delivery_min_days, preorder_delivery_max_days, preorder_message, stock_quantity)
       values ('P', $1, $2, $3, $4, $5, $6, '', $7) returning id`,
      [
        opts.price,
        categoryId,
        opts.type,
        opts.type === "pre_order",
        opts.type === "pre_order" ? (opts.min ?? 14) : null,
        opts.type === "pre_order" ? (opts.max ?? 25) : null,
        opts.type === "in_stock" ? 50 : 0,
      ],
    );
    return { id: r.rows[0].id, type: opts.type, min: opts.min ?? 14, max: opts.max ?? 25, price: opts.price };
  }

  type Line = { product: { id: string; type: "in_stock" | "pre_order"; min: number; max: number }; quantity?: number };

  async function checkout(opts: {
    lines: Line[];
    city?: string;
    state?: string;
    plan?: "pay_now" | "pay_on_delivery";
    credit?: number;
    promoFreeIbadan?: boolean;
  }) {
    const userId = await user();
    if (opts.credit !== undefined) {
      await db.query("delete from public.test_birthday_credits");
      await db.query("insert into public.test_birthday_credits (amount_ngn) values ($1)", [opts.credit]);
    } else {
      await db.query("delete from public.test_birthday_credits");
    }
    await db.query(
      "update public.store_settings set first_orders_promo_enabled = $1, first_orders_free_ibadan_delivery = $1, first_orders_promo_limit = 20 where id = 'default'",
      [opts.promoFreeIbadan === true],
    );
    const items = opts.lines.map((l) => ({
      product_id: l.product.id,
      variant_id: null,
      quantity: l.quantity ?? 1,
    }));
    const acks = opts.lines
      .filter((l) => l.product.type === "pre_order")
      .map((l) => ({
        product_id: l.product.id,
        variant_id: null,
        acknowledged: true,
        ackText: buildPreOrderAckText(l.product.min, l.product.max),
      }));
    const delivery = {
      recipientName: "Ada Okafor",
      phone: "08012345678",
      addressLine1: "12 Awolowo Avenue",
      addressLine2: "",
      city: opts.city ?? "Lagos",
      stateRegion: opts.state ?? LAGOS_ZONE,
      postalCode: "200001",
      countryCode: "NG",
      deliveryNote: "",
      paymentPlan: opts.plan ?? "pay_now",
    };
    const r = await db.query<{ r: Record<string, unknown> }>(
      "select public.create_checkout_order($1, 'ada@example.com', $2::jsonb, $3::jsonb, $4, $5::jsonb) as r",
      [userId, JSON.stringify(delivery), JSON.stringify(items), crypto.randomUUID(), JSON.stringify({ acknowledgements: acks })],
    );
    return r.rows[0].r as {
      order_id: string;
      subtotal_amount_ngn: number;
      shipping_fee_ngn: number;
      discount_amount_ngn: number;
      total_amount_ngn: number;
      payable_now_ngn: number;
      balance_due_ngn: number;
      payment_plan: string;
    };
  }

  async function feeFor(orderId: string) {
    const r = await db.query<{ status: string; amount_ngn: string }>(
      "select status, amount_ngn from public.preorder_local_fee_requests where order_id = $1",
      [orderId],
    );
    return r.rows[0] ?? null;
  }

  async function storedDeferred(orderId: string) {
    const r = await db.query<{ preorder_local_delivery_fee_ngn: string }>(
      "select preorder_local_delivery_fee_ngn from public.orders where id = $1",
      [orderId],
    );
    return Number(r.rows[0].preorder_local_delivery_fee_ngn);
  }

  it("keeps the in-stock delivery fee: below threshold, the zone fee is charged", async () => {
    const a = await product({ type: "in_stock", price: 20000 });
    const o = await checkout({ lines: [{ product: a }] });
    expect(o).toMatchObject({ subtotal_amount_ngn: 20000, shipping_fee_ngn: 3000, total_amount_ngn: 23000 });
    expect(o.payable_now_ngn ?? o.total_amount_ngn).toBe(23000);
    expect(await feeFor(o.order_id)).toBeNull();
    expect(await storedDeferred(o.order_id)).toBe(0);
  });

  it("keeps the in-stock free-shipping threshold: at or above 50,000 the fee is zero", async () => {
    const a = await product({ type: "in_stock", price: 50000 });
    const o = await checkout({ lines: [{ product: a }] });
    expect(o).toMatchObject({ shipping_fee_ngn: 0, total_amount_ngn: 50000 });
  });

  it("applies the Ibadan delivery fee for in-stock items in Ibadan", async () => {
    const a = await product({ type: "in_stock", price: 20000 });
    const o = await checkout({ lines: [{ product: a }], city: "Ibadan", state: OYO_ZONE });
    expect(o).toMatchObject({ shipping_fee_ngn: 1500, total_amount_ngn: 21500 });
  });

  it("charges no local delivery upfront on a pure pre-order cart, and records the fee as deferred", async () => {
    const p = await product({ type: "pre_order", price: 30000 });
    const o = await checkout({ lines: [{ product: p }] });
    expect(o.shipping_fee_ngn).toBe(0);
    expect(o.total_amount_ngn).toBe(30000);
    expect(o.payable_now_ngn ?? o.total_amount_ngn).toBe(30000);
    expect(await storedDeferred(o.order_id)).toBe(3000);
    expect(await feeFor(o.order_id)).toMatchObject({ status: "pending", amount_ngn: "3000.00" });
  });

  it("creates no deferred fee when a pre-order is above the free threshold", async () => {
    const p = await product({ type: "pre_order", price: 60000 });
    const o = await checkout({ lines: [{ product: p }] });
    expect(o.total_amount_ngn).toBe(60000);
    expect(await storedDeferred(o.order_id)).toBe(0);
    expect(await feeFor(o.order_id)).toBeNull();
  });

  it("mixed cart: charges the in-stock fee now and defers only the pre-order fee", async () => {
    const stock = await product({ type: "in_stock", price: 20000 });
    const pre = await product({ type: "pre_order", price: 30000 });
    const o = await checkout({ lines: [{ product: stock }, { product: pre }] });
    expect(o.subtotal_amount_ngn).toBe(50000);
    // In-stock subtotal 20,000 is below the threshold, so 3,000 is charged now.
    expect(o.shipping_fee_ngn).toBe(3000);
    expect(o.total_amount_ngn).toBe(53000);
    // Pre-order subtotal 30,000 is below the threshold, so 3,000 is deferred.
    expect(await storedDeferred(o.order_id)).toBe(3000);
    expect(await feeFor(o.order_id)).toMatchObject({ amount_ngn: "3000.00" });
  });

  it("mixed cart: each parcel's free-shipping threshold is judged on its own subtotal", async () => {
    const stock = await product({ type: "in_stock", price: 20000 });
    const pre = await product({ type: "pre_order", price: 60000 });
    const o = await checkout({ lines: [{ product: stock }, { product: pre }] });
    expect(o.shipping_fee_ngn).toBe(3000);
    expect(await storedDeferred(o.order_id)).toBe(0);
  });

  it("applies the birthday credit to items only, never to delivery fees, and never to the deferred fee", async () => {
    const stock = await product({ type: "in_stock", price: 20000 });
    const pre = await product({ type: "pre_order", price: 30000 });
    const o = await checkout({ lines: [{ product: stock }, { product: pre }] , credit: 1000 });
    expect(o.discount_amount_ngn).toBe(1000);
    expect(o.shipping_fee_ngn).toBe(3000);
    // 50,000 items - 1,000 credit + 3,000 in-stock fee
    expect(o.total_amount_ngn).toBe(52000);
    expect(await storedDeferred(o.order_id)).toBe(3000);
  });

  it("caps the birthday credit at the item subtotal", async () => {
    const pre = await product({ type: "pre_order", price: 500 });
    const o = await checkout({ lines: [{ product: pre }], credit: 1000 });
    expect(o.discount_amount_ngn).toBe(500);
    expect(o.total_amount_ngn).toBe(0);
  });

  it("uses the Ibadan delivery fee for a pre-order delivered inside Ibadan", async () => {
    const pre = await product({ type: "pre_order", price: 30000 });
    const o = await checkout({ lines: [{ product: pre }], city: "Ibadan", state: OYO_ZONE });
    expect(await storedDeferred(o.order_id)).toBe(1500);
  });

  it("waives the deferred fee when the First-N Ibadan promo applies to the delivery", async () => {
    const pre = await product({ type: "pre_order", price: 30000 });
    const o = await checkout({
      lines: [{ product: pre }],
      city: "Ibadan",
      state: OYO_ZONE,
      promoFreeIbadan: true,
    });
    expect(await storedDeferred(o.order_id)).toBe(0);
    expect(await feeFor(o.order_id)).toBeNull();
  });

  it("refuses Pay on Delivery for any cart with a pre-order line and writes no order", async () => {
    const pre = await product({ type: "pre_order", price: 30000 });
    const before = Number((await db.query<{ n: string }>("select count(*)::text n from public.orders")).rows[0].n);
    await expect(
      checkout({ lines: [{ product: pre }], city: "Ibadan", state: OYO_ZONE, plan: "pay_on_delivery" }),
    ).rejects.toThrow(/Pay on Delivery is not available for Pre-Order items/);
    const after = Number((await db.query<{ n: string }>("select count(*)::text n from public.orders")).rows[0].n);
    expect(after).toBe(before);
  });

  it("keeps Pay on Delivery working for an in-stock-only cart in Ibadan (regression)", async () => {
    const stock = await product({ type: "in_stock", price: 20000 });
    const o = await checkout({ lines: [{ product: stock }], city: "Ibadan", state: OYO_ZONE, plan: "pay_on_delivery" });
    expect(o.payment_plan).toBe("pay_on_delivery");
    expect(o.total_amount_ngn).toBe(21500);
  });

  it("refuses a pre-order without the exact acknowledgement (regression)", async () => {
    const pre = await product({ type: "pre_order", price: 30000 });
    const userId = await user();
    const delivery = {
      recipientName: "Ada Okafor", phone: "08012345678", addressLine1: "12 Awolowo Avenue", addressLine2: "",
      city: "Lagos", stateRegion: LAGOS_ZONE, postalCode: "200001", countryCode: "NG", deliveryNote: "", paymentPlan: "pay_now",
    };
    await expect(
      db.query(
        "select public.create_checkout_order($1, 'ada@example.com', $2::jsonb, $3::jsonb, $4, $5::jsonb)",
        [userId, JSON.stringify(delivery), JSON.stringify([{ product_id: pre.id, variant_id: null, quantity: 1 }]), crypto.randomUUID(), JSON.stringify({ acknowledgements: [] })],
      ),
    ).rejects.toThrow(/Pre-Order acknowledgement is required/);
  });

  it("keeps the five-argument compatibility wrapper working for in-stock carts", async () => {
    const stock = await product({ type: "in_stock", price: 20000 });
    const userId = await user();
    const delivery = {
      recipientName: "Ada Okafor", phone: "08012345678", addressLine1: "12 Awolowo Avenue", addressLine2: "",
      city: "Lagos", stateRegion: LAGOS_ZONE, postalCode: "200001", countryCode: "NG", deliveryNote: "", paymentPlan: "pay_now",
    };
    const r = await db.query<{ r: { total_amount_ngn: number } }>(
      "select public.create_checkout_order($1, 'ada@example.com', $2::jsonb, $3::jsonb, null) as r",
      [userId, JSON.stringify(delivery), JSON.stringify([{ product_id: stock.id, variant_id: null, quantity: 1 }])],
    );
    expect(Number(r.rows[0].r.total_amount_ngn)).toBe(23000);
  });
});

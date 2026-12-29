import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockVerifyUser = vi.fn();
const mockInit = vi.fn();
const mockVerifyPaystack = vi.fn();
const mockRecordVerifiedPayment = vi.fn();

vi.mock("@/lib/preorder-support", () => ({
  getPreOrderRuntime: async () => ({ supported: true }),
  detectPreOrderSupport: async () => true,
}));

vi.mock("@/lib/preorder-payment", () => ({
  recordVerifiedPaystackPayment: (...args: unknown[]) => mockRecordVerifiedPayment(...args),
}));

vi.mock("@/lib/supabase/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/client")>();
  return { ...actual, hasConfiguredSiteUrl: () => true, getSiteUrl: () => "https://nextvo.shop" };
});

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...actual,
    getSupabaseAdminClient: () => ({ rpc: mockRpc, from: mockFrom }),
    verifyAuthenticatedUser: (...args: unknown[]) => mockVerifyUser(...args),
  };
});

vi.mock("@/lib/paystack", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/paystack")>();
  return {
    ...actual,
    initializePaystackTransaction: (...args: unknown[]) => mockInit(...args),
    verifyPaystackTransaction: (...args: unknown[]) => mockVerifyPaystack(...args),
  };
});

import { GET as feeGet, POST as feePost, PUT as feePut } from "@/app/api/orders/preorder-fee/route";
import { POST as webhookPost } from "@/app/api/webhooks/paystack/route";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ORDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ORDER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REF = "nxvlf_0123456789abcdef01234567";
const SECRET = "sk_test_checkout_key";

/** A chainable, thenable fake of the Supabase query builder. */
function query(result: { data?: unknown; error?: unknown }) {
  const resolved = { data: result.data ?? null, error: result.error ?? null };
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "update", "insert", "in", "order", "limit"]) {
    builder[method] = vi.fn(() => builder);
  }
  builder.maybeSingle = vi.fn(async () => resolved);
  builder.then = (onFulfilled: (v: unknown) => unknown) => Promise.resolve(resolved).then(onFulfilled);
  return builder;
}

function jsonRequest(url: string, body: unknown, method = "POST") {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer token" },
    body: JSON.stringify(body),
  });
}

function signed(body: string) {
  return createHmac("sha512", SECRET).update(body, "utf8").digest("hex");
}

describe("pre-order local fee routes and webhook", () => {
  const original = {
    secret: process.env.PAYSTACK_SECRET_KEY,
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    service: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  beforeEach(() => {
    process.env.PAYSTACK_SECRET_KEY = SECRET;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test_key";
    mockVerifyUser.mockResolvedValue({ id: OWNER, email: "ada@example.com" });
  });

  afterEach(() => {
    vi.resetAllMocks();
    process.env.PAYSTACK_SECRET_KEY = original.secret;
    process.env.NEXT_PUBLIC_SUPABASE_URL = original.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = original.service;
  });

  /** Routes each table name to a fake query. Unknown tables return no rows. */
  function tables(map: Record<string, { data?: unknown; error?: unknown }>) {
    mockFrom.mockImplementation((table: string) => query(map[table] ?? { data: null }));
  }

  it("shows the owner only the safe fee fields, never admin or supplier columns", async () => {
    tables({
      orders: { data: { id: ORDER, user_id: OWNER } },
      preorder_local_fee_requests: {
        data: {
          status: "requested",
          amount_ngn: "1500.00",
          requested_at: "2026-12-20T10:00:00Z",
          paid_at: null,
          requested_by: "admin-user",
          supplier_cost_ngn: 999,
        },
      },
    });
    const res = await feeGet(
      new Request(`https://nextvo.shop/api/orders/preorder-fee?orderId=${ORDER}`, {
        headers: { Authorization: "Bearer token" },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { fee: Record<string, unknown> };
    expect(body.fee).toEqual({
      status: "requested",
      amountNgn: 1500,
      requestedAt: "2026-12-20T10:00:00Z",
      paidAt: null,
    });
    expect(JSON.stringify(body)).not.toMatch(/supplier|requested_by|admin-user/);
  });

  it("does not reveal another customer's fee", async () => {
    tables({ orders: { data: { id: ORDER, user_id: OTHER } } });
    const res = await feeGet(
      new Request(`https://nextvo.shop/api/orders/preorder-fee?orderId=${ORDER}`, {
        headers: { Authorization: "Bearer token" },
      }),
    );
    expect(res.status).toBe(404);
  });

  it("starts payment with the server amount, ignoring any amount the browser sends", async () => {
    // The database returns the reference the route supplied, plus the stored amount.
    mockRpc.mockImplementationOnce(async (_name: string, args: { p_reference: string }) => ({
      data: { reuse: false, reference: args.p_reference, amountNgn: 1500 },
      error: null,
    }));
    tables({ preorder_local_fee_payments: { data: null } });
    mockInit.mockResolvedValueOnce({
      authorizationUrl: "https://checkout.paystack.com/fee-1",
      accessCode: "acc_fee",
      reference: REF,
    });

    const res = await feePost(
      jsonRequest("https://nextvo.shop/api/orders/preorder-fee", {
        orderId: ORDER,
        amountNgn: 1,
        amount: 1,
      }),
    );
    expect(res.status).toBe(201);
    const [rpcName, rpcArgs] = mockRpc.mock.calls[0] as [string, Record<string, unknown>];
    expect(rpcName).toBe("nextvo_begin_preorder_local_fee_payment");
    expect(rpcArgs).toMatchObject({ p_order_id: ORDER, p_user_id: OWNER });
    expect(String(rpcArgs.p_reference)).toMatch(/^nxvlf_[a-f0-9]{24}$/);
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockInit.mock.calls[0]?.[0]).toMatchObject({ amountKobo: 150000, email: "ada@example.com" });
  });

  it("returns the stored link for a live attempt without opening a second Paystack transaction", async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        reuse: true,
        reference: REF,
        amountNgn: 1500,
        authorizationUrl: "https://checkout.paystack.com/live",
      },
      error: null,
    });
    const res = await feePost(jsonRequest("https://nextvo.shop/api/orders/preorder-fee", { orderId: ORDER }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ authorizationUrl: "https://checkout.paystack.com/live" });
    expect(mockInit).not.toHaveBeenCalled();
  });

  it("asks the customer to wait while another tap is still preparing a link", async () => {
    mockRpc.mockResolvedValueOnce({ data: { busy: true }, error: null });
    const res = await feePost(jsonRequest("https://nextvo.shop/api/orders/preorder-fee", { orderId: ORDER }));
    expect(res.status).toBe(409);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it("reports not-found for an order the caller does not own, with no existence hint", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "Order not found." } });
    const res = await feePost(
      jsonRequest("https://nextvo.shop/api/orders/preorder-fee", { orderId: OTHER_ORDER }),
    );
    expect(res.status).toBe(404);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it("marks the attempt failed when Paystack cannot initialise, so the customer can retry", async () => {
    mockRpc.mockResolvedValueOnce({
      data: { reuse: false, reference: REF, amountNgn: 1500 },
      error: null,
    });
    mockInit.mockRejectedValueOnce(new Error("Paystack down"));
    const attempts = query({ data: null });
    mockFrom.mockImplementation(() => attempts);
    const res = await feePost(jsonRequest("https://nextvo.shop/api/orders/preorder-fee", { orderId: ORDER }));
    expect(res.status).toBe(502);
    expect(attempts.update).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
    // Only an attempt still awaiting payment may be closed.
    expect(attempts.eq).toHaveBeenCalledWith("status", "initialized");
  });

  it("refuses to verify a reference that belongs to a different order", async () => {
    tables({
      orders: { data: { id: ORDER, user_id: OWNER } },
      preorder_local_fee_payments: { data: { order_id: OTHER_ORDER } },
    });
    const res = await feePut(
      jsonRequest(
        "https://nextvo.shop/api/orders/preorder-fee",
        {
          orderId: ORDER,
          reference: REF,
        },
        "PUT",
      ),
    );
    expect(res.status).toBe(400);
    expect(mockVerifyPaystack).not.toHaveBeenCalled();
  });

  it("verifies the customer's own return and settles with Paystack's amount, not the browser's", async () => {
    tables({
      orders: { data: { id: ORDER, user_id: OWNER } },
      preorder_local_fee_payments: { data: { order_id: ORDER } },
    });
    mockVerifyPaystack.mockResolvedValueOnce({
      status: "success",
      reference: REF,
      amountKobo: 150000,
      currency: "NGN",
      paidAt: null,
    });
    mockRpc.mockResolvedValueOnce({ data: { kind: "fee", result: "paid", feeStatus: "paid" }, error: null });
    const res = await feePut(
      jsonRequest(
        "https://nextvo.shop/api/orders/preorder-fee",
        {
          orderId: ORDER,
          reference: REF,
          amountKobo: 1,
        },
        "PUT",
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: "paid" });
    expect(mockRpc).toHaveBeenCalledWith("nextvo_confirm_preorder_local_fee_payment", {
      p_payment_reference: REF,
      p_amount_kobo: 150000,
      p_currency: "NGN",
    });
  });

  describe("Paystack webhook", () => {
    function webhook(event: string, reference: string, status = "success") {
      const body = JSON.stringify({ event, data: { reference, amount: 150000, currency: "NGN", status } });
      return webhookPost(
        new Request("https://nextvo.shop/api/webhooks/paystack", {
          method: "POST",
          headers: { "x-paystack-signature": signed(body) },
          body,
        }),
      );
    }

    it("settles a fee reference from Paystack's verified amount and never runs the order finalizer", async () => {
      tables({ preorder_local_fee_payments: { data: { id: "att-1" } } });
      mockVerifyPaystack.mockResolvedValueOnce({
        status: "success",
        reference: REF,
        amountKobo: 150000,
        currency: "NGN",
        paidAt: null,
      });
      mockRpc.mockResolvedValueOnce({
        data: { kind: "fee", result: "paid", feeStatus: "paid" },
        error: null,
      });

      const res = await webhook("charge.success", REF);
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith("nextvo_confirm_preorder_local_fee_payment", expect.any(Object));
      expect(mockRpc.mock.calls.some(([name]) => name === "finalize_paid_paystack_order")).toBe(false);
      expect(mockRecordVerifiedPayment).not.toHaveBeenCalled();
    });

    it("treats a replayed fee webhook as already recorded and succeeds without double counting", async () => {
      tables({ preorder_local_fee_payments: { data: { id: "att-1" } } });
      mockVerifyPaystack.mockResolvedValueOnce({
        status: "success",
        reference: REF,
        amountKobo: 150000,
        currency: "NGN",
        paidAt: null,
      });
      mockRpc.mockResolvedValueOnce({
        data: { kind: "fee", result: "already_recorded", feeStatus: "paid" },
        error: null,
      });
      const res = await webhook("charge.success", REF);
      expect(res.status).toBe(200);
    });

    it("asks Paystack to retry when a fee payment is not yet confirmed as successful", async () => {
      tables({ preorder_local_fee_payments: { data: { id: "att-1" } } });
      mockVerifyPaystack.mockResolvedValueOnce({
        status: "pending",
        reference: REF,
        amountKobo: 150000,
        currency: "NGN",
        paidAt: null,
      });
      const res = await webhook("charge.success", REF);
      expect(res.status).toBe(500);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("marks a failed fee attempt failed so the customer can retry, without touching the order", async () => {
      const attempts = query({ data: { id: "att-1" } });
      mockFrom.mockImplementation(() => attempts);
      const res = await webhook("charge.failed", REF, "failed");
      expect(res.status).toBe(200);
      expect(attempts.update).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("keeps ordinary order references on the existing finalizer path (regression)", async () => {
      tables({ preorder_local_fee_payments: { data: null } });
      mockRpc.mockResolvedValueOnce({ data: { user_id: null, stock_shortfall: false }, error: null });
      const body = JSON.stringify({
        event: "charge.success",
        data: { reference: "pay_order_ref", amount: 4250000, currency: "NGN", status: "success" },
      });
      const res = await webhookPost(
        new Request("https://nextvo.shop/api/webhooks/paystack", {
          method: "POST",
          headers: { "x-paystack-signature": signed(body) },
          body,
        }),
      );
      expect(res.status).toBe(200);
      expect(mockVerifyPaystack).not.toHaveBeenCalled();
      expect(mockRpc).toHaveBeenCalledWith(
        "finalize_paid_paystack_order",
        expect.objectContaining({
          p_payment_reference: "pay_order_ref",
        }),
      );
    });
  });
});

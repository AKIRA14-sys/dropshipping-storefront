import { createHmac } from "node:crypto";
import { buildPreOrderAckText } from "@/lib/preorder-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mockAdminRpc = vi.fn();
const mockAdminFrom = vi.fn();
const mockVerifyUser = vi.fn();
const mockInitPaystack = vi.fn();
const mockVerifyPaystack = vi.fn();
const mockGetRuntimeStatus = vi.fn();
const mockPreOrderRuntime = vi.fn();
const mockRecordVerifiedPayment = vi.fn();

vi.mock("@/lib/preorder-support", () => ({
  // Defaults to the legacy (no pre-order schema) behaviour so existing tests are
  // untouched; pre-order tests override per call.
  getPreOrderRuntime: async () => (await mockPreOrderRuntime()) ?? { supported: false },
  detectPreOrderSupport: async () => ((await mockPreOrderRuntime())?.supported === true),
}));

vi.mock("@/lib/preorder-payment", () => ({
  recordVerifiedPaystackPayment: (...args: unknown[]) => mockRecordVerifiedPayment(...args),
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...actual,
    getSupabaseAdminClient: vi.fn(() =>
      process.env.SUPABASE_SERVICE_ROLE_KEY
        ? {
            rpc: mockAdminRpc,
            from: mockAdminFrom,
          }
        : null,
    ),
    verifyAuthenticatedUser: (...args: unknown[]) => mockVerifyUser(...args),
  };
});

vi.mock("@/lib/paystack", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/paystack")>();
  return {
    ...actual,
    getCheckoutRuntimeStatus: (...args: unknown[]) => mockGetRuntimeStatus(...args),
    initializePaystackTransaction: (...args: unknown[]) => mockInitPaystack(...args),
    verifyPaystackTransaction: (...args: unknown[]) => mockVerifyPaystack(...args),
  };
});

import { GET as authRedirectGet } from "@/app/api/auth/redirect/route";
import { POST as verifyCatalogPost } from "@/app/api/catalog/verify/route";
import { POST as createOrderPost } from "@/app/api/orders/create/route";
import { PUT as balanceOrderPut } from "@/app/api/orders/balance/route";
import { POST as trackOrderPost } from "@/app/api/orders/track/route";
import { POST as verifyOrderPost } from "@/app/api/orders/verify/route";
import { POST as paystackWebhookPost } from "@/app/api/webhooks/paystack/route";

describe("Auth redirect, Paystack checkout, and API route hardening", () => {
  const originalPaystack = process.env.PAYSTACK_SECRET_KEY;
  const originalServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalSupaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

  afterEach(() => {
    vi.resetAllMocks();
    if (originalPaystack === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = originalPaystack;
    if (originalServiceRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRole;
    if (originalSupaUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupaUrl;
  });

  it("preserves recovery query parameters and blocks open-redirect URLs in /api/auth/redirect", () => {
    const pkceReq = new Request(
      "https://nextvo.shop/api/auth/redirect?code=pkce-123&type=recovery&next=//evil.example",
    );
    const pkceRes = authRedirectGet(pkceReq);
    expect(pkceRes.status).toBe(307);
    const location = new URL(pkceRes.headers.get("location")!);
    expect(location.origin).toBe("https://nextvo.shop");
    expect(location.pathname).toBe("/reset-password");
    expect(location.searchParams.get("code")).toBe("pkce-123");
    expect(location.searchParams.get("type")).toBe("recovery");

    const hashTokenReq = new Request(
      "https://nextvo.shop/api/auth/redirect?token_hash=tok-abc&type=recovery",
    );
    const hashRes = authRedirectGet(hashTokenReq);
    const hashLoc = new URL(hashRes.headers.get("location")!);
    expect(hashLoc.searchParams.get("token_hash")).toBe("tok-abc");
    expect(hashLoc.searchParams.get("type")).toBe("recovery");
  });

  it("enforces actual payload byte limits on /api/catalog/verify even when Content-Length is omitted", async () => {
    const oversizedPayload = JSON.stringify({ ids: ["x".repeat(17_000)] });
    const req = new Request("https://nextvo.shop/api/catalog/verify", {
      method: "POST",
      body: oversizedPayload,
    });
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    const chunkedReq = new Request("https://nextvo.shop/api/catalog/verify", {
      method: "POST",
      headers,
      body: oversizedPayload,
    });

    const res = await verifyCatalogPost(chunkedReq);
    expect(res.status).toBe(413);
  });

  it("fails closed with 503 on /api/orders/create when unconfigured and keeps public tracking closed (410)", async () => {
    delete process.env.PAYSTACK_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    mockGetRuntimeStatus.mockResolvedValueOnce({
      enabled: false,
      currencyCode: "NGN",
      shippingZones: [],
    });

    const createRes = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: "{}" }),
    );
    const trackRes = await trackOrderPost();
    expect(createRes.status).toBe(503);
    expect(trackRes.status).toBe(410);
  });

  it("requires authenticated Bearer user and creates a server-verified Paystack session", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_checkout_key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test_key";

    mockGetRuntimeStatus.mockResolvedValue({
      enabled: true,
      currencyCode: "NGN",
      shippingZones: [
        {
          id: "zone-lagos",
          slug: "lagos",
          name: "Lagos",
          country_code: "NG",
          states: ["Lagos"],
          is_fallback: false,
          fee_ngn: 2500,
          free_shipping_threshold_ngn: null,
          estimated_days_min: 1,
          estimated_days_max: 2,
          delivery_note: "",
          display_order: 1,
        },
      ],
    });

    mockVerifyUser.mockResolvedValueOnce(null);
    const unauthRes = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: "{}" }),
    );
    expect(unauthRes.status).toBe(401);

    mockVerifyUser.mockResolvedValueOnce({ id: "user-123", email: "ada@example.com" });
    // The full-contract query observes the untouched legacy schema, then the
    // ID-only fallback succeeds before variant validation.
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        in: async () => ({
          data: null,
          error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
        }),
      }),
    });
    // The order route loads public fulfilment truth before variant validation.
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        in: async () => ({
          data: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              fulfilment_type: "in_stock",
              preorder_enabled: false,
            },
          ],
          error: null,
        }),
      }),
    });
    // validateOrderLines() now reads the catalogue before the RPC, so the mock
    // must answer the products lookup first.
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        in: async () => ({
          data: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              name: "Wireless Charger",
              price_ngn: 40000,
              currency_code: "NGN",
              stock_quantity: 10,
              active: true,
              categories: { active: true },
              product_variants: [],
            },
          ],
          error: null,
        }),
      }),
    });
    mockAdminRpc.mockResolvedValueOnce({
      data: {
        order_id: "order-uuid-1",
        tracking_code: "NXV-20261204-11223344",
        payment_reference: "pay_20261204_11223344",
        subtotal_amount_ngn: 40000,
        shipping_fee_ngn: 2500,
        total_amount_ngn: 42500,
      },
      error: null,
    });
    mockAdminFrom.mockReturnValueOnce({
      update: () => ({
        eq: async () => ({ error: null }),
      }),
    });
    mockInitPaystack.mockResolvedValueOnce({
      authorizationUrl: "https://checkout.paystack.com/pay-session-1",
      accessCode: "acc_1",
      reference: "pay_20261204_11223344",
    });

    const validReq = new Request("https://nextvo.shop/api/orders/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-jwt",
      },
      body: JSON.stringify({
        delivery: {
          recipientName: "Ada Lovelace",
          phone: "08030000000",
          addressLine1: "12 Admiralty Way, Lekki Phase 1",
          city: "Lagos",
          stateRegion: "Lagos",
          countryCode: "NG",
        },
        items: [{ productId: "11111111-1111-4111-8111-111111111111", quantity: 1 }],
      }),
    });

    const createRes = await createOrderPost(validReq);
    expect(createRes.status).toBe(201);
    const payload = (await createRes.json()) as { authorizationUrl: string; reference: string };
    expect(payload.authorizationUrl).toBe("https://checkout.paystack.com/pay-session-1");
    expect(payload.reference).toBe("pay_20261204_11223344");
    expect(mockInitPaystack).toHaveBeenCalledWith(
      expect.objectContaining({
        amountKobo: 4250000,
        email: "ada@example.com",
        reference: "pay_20261204_11223344",
      }),
    );
  });

  it("verifies callback transactions via /api/orders/verify and signed webhooks via /api/webhooks/paystack", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_checkout_key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test_key";

    mockVerifyUser.mockResolvedValueOnce({ id: "user-123", email: "ada@example.com" });
    mockAdminFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "order-uuid-1",
                  tracking_code: "NXV-20261204-11223344",
                  status: "awaiting_payment",
                  payment_status: "pending",
                  total_amount_ngn: 42500,
                  currency_code: "NGN",
                },
                error: null,
              }),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        delete: () => ({
          eq: async () => ({ error: null }),
        }),
      });
    mockVerifyPaystack.mockResolvedValueOnce({
      status: "success",
      reference: "pay_20261204_11223344",
      amountKobo: 4250000,
      currency: "NGN",
      paidAt: "2026-12-04T12:00:00Z",
      channel: "card",
    });
    mockAdminRpc.mockResolvedValueOnce({
      data: {
        order_id: "order-uuid-1",
        tracking_code: "NXV-20261204-11223344",
        status: "paid",
        payment_status: "paid",
      },
      error: null,
    });

    const verifyRes = await verifyOrderPost(
      new Request("https://nextvo.shop/api/orders/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-jwt",
        },
        body: JSON.stringify({ reference: "pay_20261204_11223344" }),
      }),
    );
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toMatchObject({
      status: "paid",
      orderId: "order-uuid-1",
      trackingCode: "NXV-20261204-11223344",
    });

    // Webhook rejects invalid HMAC signature
    const badWebhook = await paystackWebhookPost(
      new Request("https://nextvo.shop/api/webhooks/paystack", {
        method: "POST",
        headers: { "x-paystack-signature": "invalid" },
        body: JSON.stringify({ event: "charge.success" }),
      }),
    );
    expect(badWebhook.status).toBe(401);

    // Webhook accepts valid HMAC-SHA512 signature and finalizes idempotently
    const webhookBody = JSON.stringify({
      event: "charge.success",
      data: {
        reference: "pay_20261204_11223344",
        amount: 4250000,
        currency: "NGN",
        status: "success",
      },
    });
    const validSig = createHmac("sha512", "sk_test_checkout_key").update(webhookBody, "utf8").digest("hex");
    mockAdminRpc.mockResolvedValueOnce({ data: { status: "paid" }, error: null });

    const okWebhook = await paystackWebhookPost(
      new Request("https://nextvo.shop/api/webhooks/paystack", {
        method: "POST",
        headers: { "x-paystack-signature": validSig },
        body: webhookBody,
      }),
    );
    expect(okWebhook.status).toBe(200);
  });
  it("retries ledger evidence for an already paid pre-order without finalizing again", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_checkout_key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test_key";
    const reference = "pay_20261204_11223344";
    const orderId = "44444444-4444-4444-8444-444444444444";
    mockVerifyUser.mockResolvedValue({ id: "user-123", email: "ada@example.com" });
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: orderId,
                tracking_code: "NXV-20261204-11223344",
                payment_status: "paid",
                total_amount_ngn: 42500,
                currency_code: "NGN",
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockResolvedValue({ status: "success", amountKobo: 4250000, currency: "NGN" });
    mockRecordVerifiedPayment.mockResolvedValue(undefined);

    const res = await verifyOrderPost(
      new Request("https://nextvo.shop/api/orders/verify", {
        method: "POST",
        body: JSON.stringify({ reference }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockAdminRpc).not.toHaveBeenCalled();
    expect(mockRecordVerifiedPayment).toHaveBeenCalledWith(expect.anything(), {
      orderId,
      paymentReference: reference,
      amountKobo: 4250000,
      currency: "NGN",
    });
  });

  it("retries partial POD ledger evidence without finalizing twice", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_checkout_key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test_key";
    const reference = "pay_20261204_commitment";
    const orderId = "44444444-4444-4444-8444-444444444444";
    mockVerifyUser.mockResolvedValue({ id: "user-123", email: "ada@example.com" });
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: orderId,
                tracking_code: "NXV-POD-1",
                payment_status: "commitment_paid",
                payment_plan: "pay_on_delivery",
                total_amount_ngn: 42500,
                commitment_fee_ngn: 2000,
                balance_due_ngn: 40500,
                currency_code: "NGN",
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockResolvedValue({ status: "success", amountKobo: 200000, currency: "NGN" });
    mockRecordVerifiedPayment.mockResolvedValue(undefined);

    const res = await verifyOrderPost(
      new Request("https://nextvo.shop/api/orders/verify", {
        method: "POST",
        body: JSON.stringify({ reference }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockAdminRpc).not.toHaveBeenCalled();
    expect(mockRecordVerifiedPayment).toHaveBeenCalledWith(expect.anything(), {
      orderId,
      paymentReference: reference,
      amountKobo: 200000,
      currency: "NGN",
    });
  });
});

describe("server-side pre-order checkout gate on /api/orders/create (Part 2.4)", () => {
  const originalPaystack = process.env.PAYSTACK_SECRET_KEY;
  const originalServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalSupaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

  afterEach(() => {
    vi.resetAllMocks();
    if (originalPaystack === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = originalPaystack;
    if (originalServiceRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRole;
    if (originalSupaUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupaUrl;
  });

  function primeEnv() {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.PAYSTACK_SECRET_KEY = "sk_test_checkout_key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test_key";
    mockGetRuntimeStatus.mockResolvedValue({
      enabled: true,
      currencyCode: "NGN",
      shippingZones: [
        {
          id: "zone-lagos",
          slug: "lagos",
          name: "Lagos",
          country_code: "NG",
          states: ["Lagos"],
          is_fallback: false,
          fee_ngn: 2500,
          free_shipping_threshold_ngn: null,
          estimated_days_min: 1,
          estimated_days_max: 2,
          delivery_note: "",
          display_order: 1,
        },
      ],
    });
    mockVerifyUser.mockResolvedValue({ id: "user-123", email: "ada@example.com" });
  }

  const preOrderProductId = "22222222-2222-4222-8222-222222222222";

  const requestBody = JSON.stringify({
    items: [{ productId: preOrderProductId, variantId: null, quantity: 1 }],
    delivery: {
      recipientName: "Ada Okafor",
      phone: "08012345678",
      addressLine1: "12 Awolowo Avenue",
      addressLine2: "",
      city: "Ibadan",
      stateRegion: "Oyo",
      postalCode: "200001",
      countryCode: "NG",
      deliveryNote: "",
    },
    paymentPlan: "pay_now",
    requestTestVideo: false,
    saveAddress: false,
    preOrder: {
      acknowledgements: [
        {
          productId: preOrderProductId,
          variantId: null,
          acknowledged: true,
          ackText: buildPreOrderAckText(14, 25),
        },
      ],
    },
  });

  let latestFulfilmentRows: Array<Record<string, unknown>> = [];

  function mockLineLookup(rows: Array<Record<string, unknown>>) {
    const data = rows.map((row) => {
      const fulfilment = latestFulfilmentRows.find((candidate) => candidate.id === row.id);
      if (!fulfilment) return row;
      return {
        ...row,
        fulfilment_type: fulfilment.fulfilment_type,
        preorder_enabled: fulfilment.preorder_enabled,
        preorder_delivery_min_days: fulfilment.preorder_delivery_min_days,
        preorder_delivery_max_days: fulfilment.preorder_delivery_max_days,
        preorder_message: fulfilment.preorder_message,
      };
    });
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({ in: async () => ({ data, error: null }) }),
    });
  }

  function mockFulfilmentLookup(rows: Array<Record<string, unknown>>) {
    latestFulfilmentRows = rows;
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({ in: async () => ({ data: rows, error: null }) }),
    });
  }

  it("refuses a pre-order checkout without a valid acknowledgement and creates no order", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockFulfilmentLookup([
      {
        id: preOrderProductId,
        fulfilment_type: "pre_order",
        preorder_enabled: true,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
        preorder_message: "",
      },
    ]);
    mockLineLookup([
      {
        id: preOrderProductId,
        name: "Camera Pro X2",
        price_ngn: 150000,
        currency_code: "NGN",
        stock_quantity: 0,
        active: true,
        categories: { active: true },
        product_variants: [],
      },
    ]);

    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", {
        method: "POST",
        body: JSON.stringify({
          items: [{ productId: preOrderProductId, variantId: null, quantity: 1 }],
          paymentPlan: "pay_now",
          // No preOrder acknowledgements at all
        }),
      }),
    );
    expect(res.status).toBe(400);
    const payload = await res.json();
    expect(payload.code).toBe("ack_required");
    // No payable order may be created before the ack gate passes
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("accepts a ticked acknowledgement, stores the canonical text, and forwards p_pre_order", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockFulfilmentLookup([
      {
        id: preOrderProductId,
        fulfilment_type: "pre_order",
        preorder_enabled: true,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
        preorder_message: "",
      },
    ]);
    mockLineLookup([
      {
        id: preOrderProductId,
        name: "Camera Pro X2",
        price_ngn: 150000,
        currency_code: "NGN",
        stock_quantity: 0,
        active: true,
        categories: { active: true },
        product_variants: [],
      },
    ]);
    mockAdminRpc.mockResolvedValueOnce({
      data: {
        order_id: "order-uuid-9",
        tracking_code: "NXV-20261212-55667788",
        payment_reference: "pay_20261212_55667788",
        subtotal_amount_ngn: 150000,
        shipping_fee_ngn: 2500,
        total_amount_ngn: 152500,
      },
      error: null,
    });
    mockAdminFrom.mockReturnValueOnce({
      update: () => ({ eq: async () => ({ error: null }) }),
    });
    mockInitPaystack.mockResolvedValueOnce({
      authorizationUrl: "https://checkout.paystack.com/pay-session-9",
      accessCode: "acc_9",
      reference: "pay_20261212_55667788",
    });

    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: requestBody }),
    );
    expect(res.status).toBe(201);
    expect(mockAdminRpc).toHaveBeenCalledTimes(1);
    const [fnName, args] = mockAdminRpc.mock.calls[0] as [string, Record<string, unknown>];
    expect(fnName).toBe("create_checkout_order");
    const preOrderPayload = args.p_pre_order as {
      acknowledgements: Array<{ product_id: string; acknowledged: boolean; ackText: string }>;
    };
    expect(preOrderPayload.acknowledgements).toHaveLength(1);
    const entry = preOrderPayload.acknowledgements[0]!;
    expect(entry.product_id).toBe(preOrderProductId);
    expect(entry.acknowledged).toBe(true);
    // The stored text is the server-built canonical text, not the client's copy
    expect(entry.ackText).toContain("Pre-Order");
    expect(entry.ackText).toContain("14");
    expect(entry.ackText).toContain("25");
    expect(entry.ackText).not.toContain("client-supplied");
  });

  it("uses a full contract returned after a legacy probe instead of treating it as stock", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: false });
    mockFulfilmentLookup([
      {
        id: preOrderProductId,
        fulfilment_type: "pre_order",
        preorder_enabled: true,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
        preorder_message: "",
      },
    ]);
    const body = JSON.parse(requestBody) as Record<string, unknown>;
    delete body.preOrder;

    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("ack_required");
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("keeps pure in-stock carts on the legacy call shape with no p_pre_order", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    const inStockProductId = "33333333-3333-4333-8333-333333333333";
    mockFulfilmentLookup([
      {
        id: inStockProductId,
        fulfilment_type: "in_stock",
        preorder_enabled: false,
        preorder_delivery_min_days: null,
        preorder_delivery_max_days: null,
        preorder_message: null,
      },
    ]);
    mockLineLookup([
      {
        id: inStockProductId,
        name: "Wireless Charger",
        price_ngn: 40000,
        currency_code: "NGN",
        stock_quantity: 10,
        active: true,
        categories: { active: true },
        product_variants: [],
      },
    ]);
    mockAdminRpc.mockResolvedValueOnce({
      data: {
        order_id: "order-uuid-2",
        tracking_code: "NXV-20261212-11223344",
        payment_reference: "pay_20261212_11223344",
        subtotal_amount_ngn: 40000,
        shipping_fee_ngn: 2500,
        total_amount_ngn: 42500,
      },
      error: null,
    });
    mockAdminFrom.mockReturnValueOnce({
      update: () => ({ eq: async () => ({ error: null }) }),
    });
    mockInitPaystack.mockResolvedValueOnce({
      authorizationUrl: "https://checkout.paystack.com/pay-session-2",
      accessCode: "acc_2",
      reference: "pay_20261212_11223344",
    });

    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", {
        method: "POST",
        body: JSON.stringify({
          items: [{ productId: inStockProductId, variantId: null, quantity: 1 }],
          paymentPlan: "pay_now",
        }),
      }),
    );
    expect(res.status).toBe(201);
    const [, args] = mockAdminRpc.mock.calls[0] as [string, Record<string, unknown>];
    expect("p_pre_order" in args).toBe(false);
  });

  it("refuses Pay on Delivery for a cart with a pre-order item and creates no order", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockFulfilmentLookup([
      {
        id: preOrderProductId,
        fulfilment_type: "pre_order",
        preorder_enabled: true,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
        preorder_message: "",
      },
    ]);
    mockLineLookup([
      {
        id: preOrderProductId,
        name: "Camera Pro X2",
        price_ngn: 150000,
        currency_code: "NGN",
        stock_quantity: 0,
        active: true,
        categories: { active: true },
        product_variants: [],
      },
    ]);
    const body = JSON.parse(requestBody) as Record<string, unknown>;
    body.paymentPlan = "pay_on_delivery";

    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("pay_on_delivery_unavailable_preorder");
    expect(mockAdminRpc.mock.calls.some(([name]) => name === "create_checkout_order")).toBe(false);
    expect(mockInitPaystack).not.toHaveBeenCalled();
  });

  it("confirms pre-order items using the order ID loaded for a verified balance payment", async () => {
    primeEnv();
    const token = "pod_0123456789abcdef01234567";
    const reference = "nxv_test_balance_123";
    const orderId = "44444444-4444-4444-8444-444444444444";
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: orderId,
              tracking_code: "NXV-BALANCE-1",
              payment_status: "pending",
              balance_payment_reference: reference,
              balance_due_ngn: 1000,
            },
            error: null,
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockResolvedValue({ status: "success", amountKobo: 100000, currency: "NGN" });
    mockAdminRpc.mockResolvedValue({ data: { status: "paid" }, error: null });
    mockRecordVerifiedPayment.mockResolvedValue(undefined);

    const res = await balanceOrderPut(
      new Request("https://nextvo.shop/api/orders/balance", {
        method: "PUT",
        body: JSON.stringify({ token, reference }),
      }),
    );
    expect(res.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledWith("finalize_paid_paystack_order", {
      p_payment_reference: reference,
      p_amount_kobo: 100000,
      p_currency: "NGN",
    });
    expect(mockRecordVerifiedPayment).toHaveBeenCalledTimes(1);
    expect(mockRecordVerifiedPayment.mock.calls[0]?.[1]).toMatchObject({
      orderId,
      paymentReference: reference,
      amountKobo: 100000,
      currency: "NGN",
    });
  });

  it("verifies a pending order even when its balance due is zero", async () => {
    primeEnv();
    const token = "pod_0123456789abcdef01234567";
    const reference = "nxv_test_pending_zero";
    const orderId = "44444444-4444-4444-8444-444444444444";
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: orderId,
              tracking_code: "NXV-PENDING-ZERO",
              payment_status: "pending",
              balance_payment_reference: reference,
              balance_due_ngn: 0,
            },
            error: null,
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockResolvedValue({ status: "success", amountKobo: 100000, currency: "NGN" });
    mockAdminRpc.mockResolvedValue({ data: { payment_status: "paid", balance_due_ngn: 0 }, error: null });
    mockRecordVerifiedPayment.mockResolvedValue(undefined);

    const res = await balanceOrderPut(
      new Request("https://nextvo.shop/api/orders/balance", {
        method: "PUT",
        body: JSON.stringify({ token, reference }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockVerifyPaystack).toHaveBeenCalledWith(reference);
    expect(mockAdminRpc).toHaveBeenCalledWith("finalize_paid_paystack_order", expect.anything());
    expect(mockRecordVerifiedPayment).toHaveBeenCalledTimes(1);
  });

  it("rejects a null finalization result instead of recording paid evidence", async () => {
    primeEnv();
    const token = "pod_0123456789abcdef01234567";
    const reference = "nxv_test_null_finalize";
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: "44444444-4444-4444-8444-444444444444",
              tracking_code: "NXV-NULL-FINALIZE",
              payment_status: "commitment_paid",
              balance_payment_reference: reference,
              balance_due_ngn: 1000,
            },
            error: null,
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockResolvedValue({ status: "success", amountKobo: 100000, currency: "NGN" });
    mockAdminRpc.mockResolvedValue({ data: null, error: null });

    const res = await balanceOrderPut(
      new Request("https://nextvo.shop/api/orders/balance", {
        method: "PUT",
        body: JSON.stringify({ token, reference }),
      }),
    );

    expect(res.status).toBe(409);
    expect(mockRecordVerifiedPayment).not.toHaveBeenCalled();
  });

  it("rejects an already-paid order with an unresolved balance", async () => {
    primeEnv();
    const reference = "nxv_test_unresolved_balance";
    mockVerifyUser.mockResolvedValue({ id: "user-123", email: "ada@example.com" });
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: "44444444-4444-4444-8444-444444444444",
                tracking_code: "NXV-UNRESOLVED",
                payment_status: "paid",
                payment_plan: "pay_on_delivery",
                balance_payment_reference: "nxv_test_balance_123",
                balance_due_ngn: 1000,
              },
              error: null,
            }),
          }),
        }),
      }),
    });

    const res = await verifyOrderPost(
      new Request("https://nextvo.shop/api/orders/verify", {
        method: "POST",
        body: JSON.stringify({ reference }),
      }),
    );

    expect(res.status).toBe(409);
    expect(mockVerifyPaystack).not.toHaveBeenCalled();
    expect(mockRecordVerifiedPayment).not.toHaveBeenCalled();
  });

  it("re-verifies and repairs the stored balance reference on a fully paid POD retry", async () => {
    primeEnv();
    const reference = "nxv_test_initial_pod";
    const balanceReference = "nxv_test_balance_123";
    const orderId = "44444444-4444-4444-8444-444444444444";
    mockVerifyUser.mockResolvedValue({ id: "user-123", email: "ada@example.com" });
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: orderId,
                tracking_code: "NXV-POD-PAID",
                payment_status: "paid",
                payment_plan: "pay_on_delivery",
                payment_reference: reference,
                balance_payment_reference: balanceReference,
                balance_due_ngn: 0,
                total_amount_ngn: 42500,
                commitment_fee_ngn: 2000,
                currency_code: "NGN",
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockImplementation(async (requestedReference: string) => ({
      status: "success",
      amountKobo: requestedReference === balanceReference ? 4050000 : 200000,
      currency: "NGN",
    }));
    mockRecordVerifiedPayment.mockResolvedValue(undefined);

    const res = await verifyOrderPost(
      new Request("https://nextvo.shop/api/orders/verify", {
        method: "POST",
        body: JSON.stringify({ reference }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockVerifyPaystack).toHaveBeenCalledWith(reference);
    expect(mockVerifyPaystack).toHaveBeenCalledWith(balanceReference);
    expect(mockRecordVerifiedPayment).toHaveBeenCalledTimes(2);
    expect(mockRecordVerifiedPayment.mock.calls[1]?.[1]).toMatchObject({
      orderId,
      paymentReference: balanceReference,
      amountKobo: 4050000,
    });
  });

  it("retries a paid balance ledger write without finalizing again", async () => {
    primeEnv();
    const token = "pod_0123456789abcdef01234567";
    const reference = "nxv_test_balance_123";
    const orderId = "44444444-4444-4444-8444-444444444444";
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: orderId,
              tracking_code: "NXV-BALANCE-1",
              payment_status: "paid",
              balance_payment_reference: reference,
              balance_due_ngn: 0,
            },
            error: null,
          }),
        }),
      }),
    });
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockVerifyPaystack.mockResolvedValue({ status: "success", amountKobo: 100000, currency: "NGN" });
    mockRecordVerifiedPayment.mockResolvedValue(undefined);

    const res = await balanceOrderPut(
      new Request("https://nextvo.shop/api/orders/balance", {
        method: "PUT",
        body: JSON.stringify({ token, reference }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mockAdminRpc).not.toHaveBeenCalled();
    expect(mockRecordVerifiedPayment).toHaveBeenCalledWith(expect.anything(), {
      orderId,
      paymentReference: reference,
      amountKobo: 100000,
      currency: "NGN",
    });
  });

  it("fails closed before querying when the schema state is unknown", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: false, schemaUnknown: true });
    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: requestBody }),
    );
    expect(res.status).toBe(503);
    expect(mockAdminFrom).not.toHaveBeenCalled();
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("fails closed when the fresh fulfilment query fails", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockAdminFrom.mockReturnValueOnce({
      select: () => ({
        in: async () => ({ data: null, error: { message: "permission denied", code: "42501" } }),
      }),
    });
    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: requestBody }),
    );
    expect(res.status).toBe(503);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("rejects a missing fresh product row instead of assuming in-stock", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockFulfilmentLookup([]);
    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: requestBody }),
    );
    expect(res.status).toBe(409);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("rejects an uppercase legacy product type at checkout", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockFulfilmentLookup([
      {
        id: preOrderProductId,
        fulfilment_type: "PRE_ORDER",
        preorder_enabled: true,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
        preorder_message: "",
      },
    ]);
    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: requestBody }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("pre_order_unavailable");
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("rejects a paused per-product pre-order", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockFulfilmentLookup([
      {
        id: preOrderProductId,
        fulfilment_type: "pre_order",
        preorder_enabled: false,
        preorder_delivery_min_days: 14,
        preorder_delivery_max_days: 25,
        preorder_message: "",
      },
    ]);
    const res = await createOrderPost(
      new Request("https://nextvo.shop/api/orders/create", { method: "POST", body: requestBody }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("pre_order_unavailable");
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("returns a retryable webhook error when the verified ledger write fails", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockAdminRpc.mockResolvedValue({ data: { status: "paid" }, error: null });
    mockRecordVerifiedPayment
      .mockRejectedValueOnce(new Error("ledger temporarily unavailable"))
      .mockResolvedValueOnce(undefined);
    const webhookBody = JSON.stringify({
      event: "charge.success",
      data: { reference: "pay_ref_retry", amount: 4250000, currency: "NGN", status: "success" },
    });
    const validSig = createHmac("sha512", "sk_test_checkout_key").update(webhookBody, "utf8").digest("hex");
    const request = () =>
      new Request("https://nextvo.shop/api/webhooks/paystack", {
        method: "POST",
        headers: { "x-paystack-signature": validSig },
        body: webhookBody,
      });

    const failed = await paystackWebhookPost(request());
    expect(failed.status).toBe(500);
    expect(mockRecordVerifiedPayment).toHaveBeenCalledTimes(1);

    const retried = await paystackWebhookPost(request());
    expect(retried.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledTimes(2);
    expect(mockRecordVerifiedPayment).toHaveBeenCalledTimes(2);
  });

  it("does not finalize a webhook when the pre-order schema state is unknown", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: false, schemaUnknown: true });
    const webhookBody = JSON.stringify({
      event: "charge.success",
      data: { reference: "pay_ref_unknown", amount: 4250000, currency: "NGN", status: "success" },
    });
    const validSig = createHmac("sha512", "sk_test_checkout_key").update(webhookBody, "utf8").digest("hex");

    const res = await paystackWebhookPost(
      new Request("https://nextvo.shop/api/webhooks/paystack", {
        method: "POST",
        headers: { "x-paystack-signature": validSig },
        body: webhookBody,
      }),
    );

    expect(res.status).toBe(503);
    expect(mockAdminRpc).not.toHaveBeenCalled();
    expect(mockRecordVerifiedPayment).not.toHaveBeenCalled();
  });

  it("does not finalize a webhook when the fulfilment schema is only partially available", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: false, typeOnly: true });
    const webhookBody = JSON.stringify({
      event: "charge.success",
      data: { reference: "pay_ref_type_only", amount: 4250000, currency: "NGN", status: "success" },
    });
    const validSig = createHmac("sha512", "sk_test_checkout_key").update(webhookBody, "utf8").digest("hex");

    const res = await paystackWebhookPost(
      new Request("https://nextvo.shop/api/webhooks/paystack", {
        method: "POST",
        headers: { "x-paystack-signature": validSig },
        body: webhookBody,
      }),
    );

    expect(res.status).toBe(503);
    expect(mockAdminRpc).not.toHaveBeenCalled();
    expect(mockRecordVerifiedPayment).not.toHaveBeenCalled();
  });

  it("records verified evidence after a VERIFIED webhook payment", async () => {
    primeEnv();
    mockPreOrderRuntime.mockResolvedValue({ supported: true });
    mockRecordVerifiedPayment.mockResolvedValue(undefined);
    mockAdminRpc.mockResolvedValueOnce({ data: { status: "paid" }, error: null });
    const webhookBody = JSON.stringify({
      event: "charge.success",
      data: { reference: "pay_ref_preorder", amount: 4250000, currency: "NGN", status: "success" },
    });
    const validSig = createHmac("sha512", "sk_test_checkout_key").update(webhookBody, "utf8").digest("hex");

    const res = await paystackWebhookPost(
      new Request("https://nextvo.shop/api/webhooks/paystack", {
        method: "POST",
        headers: { "x-paystack-signature": validSig },
        body: webhookBody,
      }),
    );
    expect(res.status).toBe(200);
    // Only ever after finalize succeeded - never from a browser redirect
    expect(mockAdminRpc).toHaveBeenCalledWith("finalize_paid_paystack_order", expect.anything());
    expect(mockRecordVerifiedPayment).toHaveBeenCalledTimes(1);
    expect(mockRecordVerifiedPayment.mock.calls[0]?.[1]).toMatchObject({
      paymentReference: "pay_ref_preorder",
      amountKobo: 4250000,
      currency: "NGN",
    });
  });
});

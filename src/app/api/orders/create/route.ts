import { NextResponse } from "next/server";
import { CART_UUID_PATTERN } from "@/lib/cart-utils";
import { validateOrderLines } from "@/lib/order-variant-validation";
import {
  parsePreOrderAckPayload,
  readFulfilmentFromRow,
  validatePreOrderCheckout,
  type ProductFulfilment,
} from "@/lib/preorder-contract";
import { getPreOrderRuntime } from "@/lib/preorder-support";
import { getCheckoutRuntimeStatus, initializePaystackTransaction, nairaToKobo } from "@/lib/paystack";
import { getSiteUrl, hasConfiguredSiteUrl } from "@/lib/supabase/client";
import { getSupabaseAdminClient, verifyAuthenticatedUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 16_000;

interface CreateOrderBody {
  delivery?: {
    recipientName?: unknown;
    phone?: unknown;
    addressLine1?: unknown;
    addressLine2?: unknown;
    city?: unknown;
    stateRegion?: unknown;
    postalCode?: unknown;
    countryCode?: unknown;
    deliveryNote?: unknown;
  };
  paymentPlan?: unknown;
  requestTestVideo?: unknown;
  deviceToken?: unknown;
  items?: unknown;
  preOrder?: unknown;
  saveAddress?: unknown;
  addressLabel?: unknown;
}

interface CreatedOrderRpcResult {
  order_id: string;
  tracking_code: string;
  payment_reference: string;
  payment_plan?: "pay_now" | "pay_on_delivery";
  subtotal_amount_ngn: number;
  shipping_fee_ngn: number;
  total_amount_ngn: number;
  commitment_fee_ngn?: number;
  payable_now_ngn?: number;
  balance_due_ngn?: number;
  balance_payment_token?: string | null;
  delivery_pin?: string;
  promo_free_delivery_applied?: boolean;
  promo_gift_label?: string;
  currency_code: string;
  shipping_zone_name: string;
}

function callbackBaseOrigin(request: Request): string {
  if (hasConfiguredSiteUrl()) return getSiteUrl();
  const incoming = new URL(request.url);
  return incoming.origin;
}

export async function POST(request: Request) {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };

  const runtimeStatus = await getCheckoutRuntimeStatus();
  if (!runtimeStatus.enabled) {
    return NextResponse.json(
      { error: "Checkout is not open yet. No order was created and no payment was taken." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const declaredSize = Number(request.headers.get("content-length") || 0);
  if (declaredSize > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Request is too large." }, { status: 413, headers: noStoreHeaders });
  }

  const user = await verifyAuthenticatedUser(request);
  if (!user || !user.email) {
    return NextResponse.json(
      { error: "Please sign in with a verified email address to continue to checkout." },
      { status: 401, headers: noStoreHeaders },
    );
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Checkout service is unavailable right now." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  let body: CreateOrderBody;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Request is too large." }, { status: 413, headers: noStoreHeaders });
    }
    body = JSON.parse(raw) as CreateOrderBody;
  } catch {
    return NextResponse.json(
      { error: "Could not read checkout request." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 25) {
    return NextResponse.json(
      { error: "Your cart must contain between 1 and 25 items." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const normalizedItems: { product_id: string; variant_id: string | null; quantity: number }[] = [];
  for (const rawItem of body.items) {
    if (!rawItem || typeof rawItem !== "object") {
      return NextResponse.json({ error: "Invalid cart item." }, { status: 400, headers: noStoreHeaders });
    }
    const item = rawItem as Record<string, unknown>;
    const productId = typeof item.productId === "string" ? item.productId.trim() : "";
    const variantId =
      item.variantId === null || item.variantId === undefined
        ? null
        : typeof item.variantId === "string"
          ? item.variantId.trim()
          : "invalid";
    const quantity = Number(item.quantity);

    if (
      !CART_UUID_PATTERN.test(productId) ||
      (variantId !== null && !CART_UUID_PATTERN.test(variantId)) ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 20
    ) {
      return NextResponse.json(
        { error: "Invalid cart line item details." },
        { status: 400, headers: noStoreHeaders },
      );
    }
    normalizedItems.push({ product_id: productId, variant_id: variantId, quantity });
  }

  // Pre-order fulfilment truth (Part 2.4): read the database's fulfilment state
  // for the requested products first. The client never decides what is
  // pre-order; on the legacy schema every line behaves exactly as before.
  const preOrderRuntime = (await getPreOrderRuntime()) ?? { supported: false, globalEnabled: false };
  let preOrderPayload: {
    acknowledgements: Array<{
      product_id: string;
      variant_id: string | null;
      acknowledged: true;
      ackText: string;
    }>;
  } | null = null;
  const preOrderStockExempt = new Set<string>();
  let fulfilmentByProduct = new Map<string, ProductFulfilment>();
  if (preOrderRuntime.supported) {
    const { data: fulfilmentRows } = await admin
      .from("products")
      .select(
        "id,fulfilment_type,pre_order_enabled,pre_order_estimate_min_days,pre_order_estimate_max_days,pre_order_message",
      )
      .in(
        "id",
        normalizedItems.map((item) => item.product_id),
      );
    fulfilmentByProduct = new Map<string, ProductFulfilment>(
      ((fulfilmentRows ?? []) as Array<Record<string, unknown>>).map((row) => [
        String(row.id),
        readFulfilmentFromRow(row),
      ]),
    );
    for (const item of normalizedItems) {
      const fulfilment = fulfilmentByProduct.get(item.product_id);
      if (
        fulfilment?.type === "PRE_ORDER" &&
        fulfilment.preOrder?.enabled === true &&
        preOrderRuntime.globalEnabled &&
        fulfilment.preOrder.estimateMinDays !== null &&
        fulfilment.preOrder.estimateMaxDays !== null &&
        fulfilment.preOrder.estimateMinDays > 0 &&
        fulfilment.preOrder.estimateMaxDays >= fulfilment.preOrder.estimateMinDays
      ) {
        preOrderStockExempt.add(item.product_id);
      }
    }
    const gate = validatePreOrderCheckout(
      normalizedItems.map((item) => ({
        productId: item.product_id,
        variantId: item.variant_id,
        fulfilment: fulfilmentByProduct.get(item.product_id) ?? { type: "IN_STOCK", preOrder: null },
      })),
      parsePreOrderAckPayload(body.preOrder),
      preOrderRuntime,
    );
    if (!gate.ok) {
      return NextResponse.json(
        { error: gate.error, code: gate.code ?? "pre_order_unavailable" },
        { status: gate.code === "schema_unavailable" ? 503 : 400, headers: noStoreHeaders },
      );
    }
    preOrderPayload = gate.payload ?? null;
  }

  // Server-side variant + stock gate. The SQL RPC re-checks everything, but it
  // cannot say *which* option is wrong — this runs first so the customer gets a
  // precise message and no order row is written for an invalid selection.
  // Valid pre-order lines are exempt from local stock limits (supplier-ordered).
  const lineCheck = await validateOrderLines(admin, normalizedItems, {
    stockExemptProductIds: preOrderStockExempt,
  });
  if (!lineCheck.ok) {
    return NextResponse.json(
      {
        error: lineCheck.failure.error,
        code: lineCheck.failure.code,
        productId: lineCheck.failure.productId,
        variantId: lineCheck.failure.variantId,
      },
      { status: 409, headers: noStoreHeaders },
    );
  }

  const paymentPlan = body.paymentPlan === "pay_on_delivery" ? "pay_on_delivery" : "pay_now";
  const requestTestVideo = body.requestTestVideo === true;

  const deliveryInput = body.delivery ?? {};
  const deliveryPayload = {
    recipientName: typeof deliveryInput.recipientName === "string" ? deliveryInput.recipientName.trim() : "",
    phone: typeof deliveryInput.phone === "string" ? deliveryInput.phone.trim() : "",
    addressLine1: typeof deliveryInput.addressLine1 === "string" ? deliveryInput.addressLine1.trim() : "",
    addressLine2: typeof deliveryInput.addressLine2 === "string" ? deliveryInput.addressLine2.trim() : "",
    city: typeof deliveryInput.city === "string" ? deliveryInput.city.trim() : "",
    stateRegion: typeof deliveryInput.stateRegion === "string" ? deliveryInput.stateRegion.trim() : "",
    postalCode: typeof deliveryInput.postalCode === "string" ? deliveryInput.postalCode.trim() : "",
    countryCode:
      typeof deliveryInput.countryCode === "string" ? deliveryInput.countryCode.trim().toUpperCase() : "NG",
    deliveryNote: typeof deliveryInput.deliveryNote === "string" ? deliveryInput.deliveryNote.trim() : "",
    paymentPlan,
    requestTestVideo,
  };

  // NEZUKO profile, used only to apply an existing birthday credit. The credit
  // is re-validated in SQL, so a forged token cannot discount an order.
  let profileId: string | null = null;
  if (typeof body.deviceToken === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(body.deviceToken.trim())) {
    const { data: profileRow } = await admin
      .from("ai_customer_profiles")
      .select("id,user_id")
      .eq("device_token", body.deviceToken.trim())
      .maybeSingle();
    if (profileRow && (!profileRow.user_id || profileRow.user_id === user.id)) {
      profileId = String(profileRow.id);
    }
  }

  const { data: rpcData, error: rpcError } = await admin.rpc("create_checkout_order", {
    p_user_id: user.id,
    p_customer_email: user.email,
    p_delivery: deliveryPayload,
    p_items: normalizedItems,
    p_profile_id: profileId,
    // Only sent when the pre-order schema is live and acknowledged pre-order
    // lines exist; pure in-stock carts keep the legacy call shape.
    ...(preOrderPayload ? { p_pre_order: preOrderPayload } : {}),
  });

  if (rpcError || !rpcData) {
    // 22023 = validation refused, 42023 = pre-order acknowledgement gate.
    const isValidationError = rpcError?.code === "22023" || rpcError?.code === "42023";
    const status = isValidationError ? 400 : 500;
    const message = isValidationError
      ? rpcError.message
      : "We could not prepare your order right now. No payment was taken.";
    return NextResponse.json({ error: message }, { status, headers: noStoreHeaders });
  }

  const created = rpcData as CreatedOrderRpcResult;

  // Safety guard: never charge full price if user picked Pay on Delivery before SQL migration 010 is applied
  if (paymentPlan === "pay_on_delivery" && created.payment_plan !== "pay_on_delivery") {
    await admin.rpc("mark_failed_paystack_order", { p_payment_reference: created.payment_reference });
    return NextResponse.json(
      {
        error:
          "Pay on Delivery commitment-fee setup requires running database migration 010 in Supabase first. Please use Pay Now or apply migration 010.",
      },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const payableNowNgn = Number(created.payable_now_ngn ?? created.total_amount_ngn);
  const amountKobo = nairaToKobo(payableNowNgn);
  if (amountKobo < 100) {
    await admin.rpc("mark_failed_paystack_order", { p_payment_reference: created.payment_reference });
    return NextResponse.json(
      { error: "Payable amount must be at least ₦1.00 to process payment." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  if (body.saveAddress === true) {
    const label =
      typeof body.addressLabel === "string" && body.addressLabel.trim()
        ? body.addressLabel.trim().slice(0, 40)
        : "Delivery";
    await admin.from("customer_addresses").insert({
      user_id: user.id,
      label,
      recipient_name: deliveryPayload.recipientName,
      phone: deliveryPayload.phone,
      address_line_1: deliveryPayload.addressLine1,
      address_line_2: deliveryPayload.addressLine2,
      city: deliveryPayload.city,
      state_region: deliveryPayload.stateRegion,
      postal_code: deliveryPayload.postalCode,
      country_code: "NG",
      is_default: false,
    });
  }

  try {
    const callbackUrl = `${callbackBaseOrigin(request)}/checkout/verify`;
    const initialized = await initializePaystackTransaction({
      email: user.email,
      amountKobo,
      reference: created.payment_reference,
      callbackUrl,
      metadata: {
        order_id: created.order_id,
        tracking_code: created.tracking_code,
        user_id: user.id,
        payment_plan: created.payment_plan ?? "pay_now",
      },
    });

    await admin
      .from("orders")
      .update({ paystack_access_code: initialized.accessCode })
      .eq("id", created.order_id);

    return NextResponse.json(
      {
        authorizationUrl: initialized.authorizationUrl,
        reference: initialized.reference,
        orderId: created.order_id,
        trackingCode: created.tracking_code,
        paymentPlan: created.payment_plan ?? "pay_now",
        subtotalAmountNgn: Number(created.subtotal_amount_ngn),
        shippingFeeNgn: Number(created.shipping_fee_ngn),
        totalAmountNgn: Number(created.total_amount_ngn),
        payableNowNgn,
        balanceDueNgn: Number(created.balance_due_ngn ?? 0),
        currencyCode: "NGN",
      },
      { status: 201, headers: noStoreHeaders },
    );
  } catch {
    await admin.rpc("mark_failed_paystack_order", { p_payment_reference: created.payment_reference });
    return NextResponse.json(
      {
        error: "Could not connect to Paystack right now. Your order was cancelled and no payment was taken.",
      },
      { status: 502, headers: noStoreHeaders },
    );
  }
}

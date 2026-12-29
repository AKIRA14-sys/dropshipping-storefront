import { NextResponse } from "next/server";
import { CART_UUID_PATTERN } from "@/lib/cart-utils";
import { validateOrderLines } from "@/lib/order-variant-validation";
import {
  hasRequiredPreorderContract,
  isInvalidPreorderRow,
  isPreOrderSchemaIncomplete,
  isPreOrderPurchasable,
  parsePreOrderAckPayload,
  PRE_ORDER_PRODUCT_COLUMNS,
  PRE_ORDER_PROBE_COLUMN,
  readPreorderInfoFromRow,
  validatePreOrderCheckout,
  type PreorderInfo,
  type PreorderRuntime,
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
  preorder_local_delivery_fee_ngn?: number;
}

function callbackBaseOrigin(request: Request): string {
  if (hasConfiguredSiteUrl()) return getSiteUrl();
  const incoming = new URL(request.url);
  return incoming.origin;
}

type OrderAdmin = NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
type QueryError = { message?: string; code?: string | null };

function isMissingFulfilmentType(error: QueryError): boolean {
  const message = error.message?.toLowerCase() ?? "";
  const namesType = message.includes(PRE_ORDER_PROBE_COLUMN);
  if (!namesType) return false;
  if (error.code === "42703") {
    return message.includes("does not exist") || message.includes("undefined");
  }
  if (error.code === "PGRST204") {
    return message.includes("could not find") || message.includes("not found") || message.includes("schema cache");
  }
  return message.includes("schema cache") &&
    (message.includes("could not find") || message.includes("not found"));
}

/** Load the current public fulfilment contract independently of the catalogue cache. */
async function loadOrderFulfilmentRows(
  admin: OrderAdmin,
  productIds: string[],
  runtime: PreorderRuntime,
): Promise<{ rows: Record<string, unknown>[]; error: QueryError | null; runtime: PreorderRuntime }> {
  const query = (select: string) =>
    admin.from("products").select(select).in("id", productIds);

  // Always ask for the full public contract. If Admin deployed between the
  // fresh probe and this query, a successful response is stronger evidence than
  // the probe and must not be mistaken for a legacy in-stock row.
  const result = await query(`id, ${PRE_ORDER_PRODUCT_COLUMNS}`);
  if (!result.error && Array.isArray(result.data)) {
    return {
      rows: result.data as unknown as Record<string, unknown>[],
      error: null,
      runtime: { supported: true },
    };
  }

  // Only a confirmed missing type column proves the untouched legacy schema.
  // Missing configuration columns, permission errors, and malformed responses
  // remain retryable failures rather than permission to sell as in-stock.
  if (result.error && !runtime.supported && isMissingFulfilmentType(result.error)) {
    const legacyResult = await query("id");
    if (!legacyResult.error && Array.isArray(legacyResult.data)) {
      return {
        rows: legacyResult.data as unknown as Record<string, unknown>[],
        error: null,
        runtime: { supported: false },
      };
    }
    return {
      rows: [],
      error: legacyResult.error ?? { message: "Legacy fulfilment query returned no row collection." },
      runtime: { supported: false },
    };
  }

  return {
    rows: [],
    error: result.error ?? { message: "Fulfilment query returned no row collection." },
    runtime,
  };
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

  // Fulfilment truth always comes from the database. A cached probe can help
  // the catalogue, but it must never be used to skip this order-time gate.
  const preOrderRuntime = (await getPreOrderRuntime({ fresh: true })) ?? { supported: false };
  if (isPreOrderSchemaIncomplete(preOrderRuntime)) {
    return NextResponse.json(
      { error: "We could not verify product availability. No order was created.", code: "product_unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }
  const productIds = [...new Set(normalizedItems.map((item) => item.product_id))];
  const fulfilmentResult = await loadOrderFulfilmentRows(admin, productIds, preOrderRuntime);
  if (fulfilmentResult.error) {
    console.error("Order fulfilment lookup failed", fulfilmentResult.error.code || "unknown");
    return NextResponse.json(
      { error: "We could not verify product availability. No order was created.", code: "product_unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const orderRuntime = fulfilmentResult.runtime;
  const rowsById = new Map(
    fulfilmentResult.rows.map((row) => [String(row.id), row] as const),
  );
  const checkoutLines: Array<{
    productId: string;
    variantId: string | null;
    info: PreorderInfo | null;
  }> = [];

  for (const item of normalizedItems) {
    const row = rowsById.get(item.product_id);
    if (!row) {
      return NextResponse.json(
        {
          error: "One of the products in your bag is no longer available. Please review your cart.",
          code: "product_unavailable",
          productId: item.product_id,
          variantId: item.variant_id,
        },
        { status: 409, headers: noStoreHeaders },
      );
    }
    if (!hasRequiredPreorderContract(row, orderRuntime)) {
      return NextResponse.json(
        { error: "We could not verify product availability. No order was created.", code: "product_unavailable" },
        { status: 503, headers: noStoreHeaders },
      );
    }
    const info = readPreorderInfoFromRow(row);
    // If the probe and the actual query disagree, pre-orders remain blocked;
    // untouched in-stock legacy rows can still use the existing flow.
    const rowRuntime = orderRuntime.supported ? orderRuntime : { supported: false };
    if (isInvalidPreorderRow(row, rowRuntime)) {
      return NextResponse.json(
        {
          error: `This item is not available for Pre-Order right now (ID: ${item.product_id}). Please remove it from your bag.`,
          code: "pre_order_unavailable",
          productId: item.product_id,
          variantId: item.variant_id,
        },
        { status: 400, headers: noStoreHeaders },
      );
    }
    if (info?.fulfilmentType === "pre_order") {
      if (!isPreOrderPurchasable(info, orderRuntime)) {
        return NextResponse.json(
          { error: "This Pre-Order is no longer available.", code: "pre_order_unavailable" },
          { status: 400, headers: noStoreHeaders },
        );
      }
    }
    checkoutLines.push({ productId: item.product_id, variantId: item.variant_id, info });
  }

  const gate = validatePreOrderCheckout(
    checkoutLines,
    parsePreOrderAckPayload(body.preOrder),
    orderRuntime,
  );
  if (!gate.ok) {
    return NextResponse.json(
      { error: gate.error, code: gate.code ?? "pre_order_unavailable" },
      { status: gate.code === "schema_unavailable" ? 503 : 400, headers: noStoreHeaders },
    );
  }
  const preOrderPayload = gate.payload ?? null;

  // Server-side variant + stock gate. The SQL RPC re-checks everything, but it
  // cannot say *which* option is wrong — this runs first so the customer gets a
  // precise message and no order row is written for an invalid selection.
  // The validator reloads the rows and derives any stock exemption itself.
  const lineCheck = await validateOrderLines(admin, normalizedItems, {
    preOrderRuntime: orderRuntime,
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

  // Pay on Delivery settles the whole order later through the rider balance link.
  // Pre-order items need their own payment rules, so a cart containing any
  // pre-order line must pay the product price now.
  if (preOrderPayload && paymentPlan === "pay_on_delivery") {
    return NextResponse.json(
      {
        error:
          "Pay on Delivery is not available for carts with Pre-Order items. Pay the product price now; the local delivery fee for Pre-Order items is paid separately when it reaches NEXTVO.",
        code: "pay_on_delivery_unavailable_preorder",
      },
      { status: 400, headers: noStoreHeaders },
    );
  }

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
        // Recorded for a later payment request; never part of this Paystack amount.
        deferredLocalDeliveryFeeNgn: Number(created.preorder_local_delivery_fee_ngn ?? 0),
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

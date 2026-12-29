import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import {
  initializePaystackTransaction,
  isPaystackConfigured,
  nairaToKobo,
  verifyPaystackTransaction,
} from "@/lib/paystack";
import { getStoreSettings } from "@/lib/store-settings-server";
import { getSiteUrl, hasConfiguredSiteUrl } from "@/lib/supabase/client";
import { getPreOrderRuntime } from "@/lib/preorder-support";
import { isPreOrderSchemaIncomplete } from "@/lib/preorder-contract";
import { recordVerifiedPaystackPayment } from "@/lib/preorder-payment";
import { getSupabaseAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
const TOKEN_PATTERN = /^pod_[a-f0-9]{24,64}$/;
const REFERENCE_PATTERN = /^[a-zA-Z0-9_-]{6,100}$/;

function originFromRequest(request: Request): string {
  if (hasConfiguredSiteUrl()) return getSiteUrl();
  return new URL(request.url).origin;
}

function maskFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0] || "Customer";
  return first;
}

export async function GET(request: Request) {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };
  const url = new URL(request.url);
  const token = (url.searchParams.get("token") || "").trim();

  if (!TOKEN_PATTERN.test(token)) {
    return NextResponse.json(
      { error: "Invalid balance payment link." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503, headers: noStoreHeaders });
  }

  const [{ data: orderRow, error }, settings] = await Promise.all([
    admin
      .from("orders")
      .select(
        "id,tracking_code,customer_name,delivery_city,delivery_state,status,payment_status,payment_plan,subtotal_amount_ngn,shipping_fee_ngn,total_amount_ngn,commitment_fee_ngn,amount_paid_ngn,balance_due_ngn,rider_name,order_items(product_name,variant_label,quantity)",
      )
      .eq("balance_payment_token", token)
      .maybeSingle(),
    getStoreSettings(),
  ]);

  if (error || !orderRow) {
    return NextResponse.json(
      { error: "Balance payment link not found." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  const balanceUrl = `${originFromRequest(request)}/pay-balance/${encodeURIComponent(token)}`;
  const qrSvg = await QRCode.toString(balanceUrl, {
    type: "svg",
    margin: 1,
    width: 240,
    color: { dark: "#0f172a", light: "#ffffff" },
  });

  const rawItems = Array.isArray(orderRow.order_items) ? orderRow.order_items : [];

  return NextResponse.json(
    {
      trackingCode: String(orderRow.tracking_code || ""),
      customerFirstName: maskFirstName(String(orderRow.customer_name || "")),
      deliveryCity: String(orderRow.delivery_city || ""),
      deliveryState: String(orderRow.delivery_state || ""),
      status: String(orderRow.status || ""),
      paymentStatus: String(orderRow.payment_status || ""),
      subtotalAmountNgn: Number(orderRow.subtotal_amount_ngn ?? 0),
      shippingFeeNgn: Number(orderRow.shipping_fee_ngn ?? 0),
      totalAmountNgn: Number(orderRow.total_amount_ngn ?? 0),
      commitmentFeeNgn: Number(orderRow.commitment_fee_ngn ?? 0),
      amountPaidNgn: Number(orderRow.amount_paid_ngn ?? 0),
      balanceDueNgn: Number(orderRow.balance_due_ngn ?? 0),
      riderName: String(orderRow.rider_name || ""),
      items: rawItems.map((item: Record<string, unknown>) => ({
        productName: String(item.product_name || ""),
        variantLabel: typeof item.variant_label === "string" ? item.variant_label : null,
        quantity: Number(item.quantity || 1),
      })),
      balanceUrl,
      qrSvg,
      whatsappNumber: settings.whatsappNumber,
    },
    { headers: noStoreHeaders },
  );
}

export async function POST(request: Request) {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };
  if (!isPaystackConfigured()) {
    return NextResponse.json(
      { error: "Paystack is not configured yet." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503, headers: noStoreHeaders });
  }

  let token: string;
  try {
    const body = (await request.json()) as { token?: unknown };
    token = typeof body?.token === "string" ? body.token.trim() : "";
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: noStoreHeaders });
  }

  if (!TOKEN_PATTERN.test(token)) {
    return NextResponse.json({ error: "Invalid balance token." }, { status: 400, headers: noStoreHeaders });
  }

  const { data: orderRow, error } = await admin
    .from("orders")
    .select("id,tracking_code,customer_email,payment_status,balance_due_ngn")
    .eq("balance_payment_token", token)
    .maybeSingle();

  if (error || !orderRow) {
    return NextResponse.json({ error: "Order not found." }, { status: 404, headers: noStoreHeaders });
  }

  if (orderRow.payment_status === "paid" || Number(orderRow.balance_due_ngn) <= 0) {
    return NextResponse.json(
      { alreadyPaid: true, trackingCode: orderRow.tracking_code },
      { headers: noStoreHeaders },
    );
  }

  if (orderRow.payment_status !== "commitment_paid") {
    return NextResponse.json(
      { error: "Commitment fee has not been confirmed on this order yet." },
      { status: 409, headers: noStoreHeaders },
    );
  }

  const amountKobo = nairaToKobo(Number(orderRow.balance_due_ngn));
  const balanceRef = `nxvbal_${randomBytes(12).toString("hex")}`;

  const { error: refErr } = await admin
    .from("orders")
    .update({ balance_payment_reference: balanceRef })
    .eq("id", orderRow.id);

  if (refErr) {
    return NextResponse.json(
      { error: "Could not prepare balance payment reference." },
      { status: 500, headers: noStoreHeaders },
    );
  }

  try {
    const callbackUrl = `${originFromRequest(request)}/pay-balance/${encodeURIComponent(token)}`;
    const initialized = await initializePaystackTransaction({
      email: String(orderRow.customer_email || "customer@nextvo.shop"),
      amountKobo,
      reference: balanceRef,
      callbackUrl,
      metadata: {
        order_id: orderRow.id,
        tracking_code: orderRow.tracking_code,
        payment_stage: "delivery_balance",
      },
    });

    return NextResponse.json(
      {
        authorizationUrl: initialized.authorizationUrl,
        reference: initialized.reference,
      },
      { status: 201, headers: noStoreHeaders },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not connect to Paystack right now. Please try again." },
      { status: 502, headers: noStoreHeaders },
    );
  }
}

export async function PUT(request: Request) {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };
  if (!isPaystackConfigured()) {
    return NextResponse.json({ error: "Paystack not configured." }, { status: 503, headers: noStoreHeaders });
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503, headers: noStoreHeaders });
  }

  let token: string;
  let reference: string;
  try {
    const body = (await request.json()) as { token?: unknown; reference?: unknown };
    token = typeof body?.token === "string" ? body.token.trim() : "";
    reference = typeof body?.reference === "string" ? body.reference.trim() : "";
  } catch {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400, headers: noStoreHeaders });
  }

  if (!TOKEN_PATTERN.test(token) || !REFERENCE_PATTERN.test(reference)) {
    return NextResponse.json(
      { error: "Invalid verification details." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const { data: orderRow, error } = await admin
    .from("orders")
    .select("id,tracking_code,payment_status,balance_payment_reference,balance_due_ngn")
    .eq("balance_payment_token", token)
    .maybeSingle();

  if (error || !orderRow) {
    return NextResponse.json({ error: "Order not found." }, { status: 404, headers: noStoreHeaders });
  }

  const balanceDueNgn = Number(orderRow.balance_due_ngn);
  const isSettled =
    balanceDueNgn <= 0 &&
    (orderRow.payment_status === "paid" || orderRow.payment_status === "commitment_paid");
  if (isSettled) {
    // If finalization succeeded but the ledger write failed, retry only that
    // idempotent write after re-verifying the active balance reference.
    if (orderRow.balance_payment_reference !== reference) {
      return NextResponse.json(
        { status: "paid", trackingCode: orderRow.tracking_code },
        { headers: noStoreHeaders },
      );
    }
    try {
      const preorderRuntime = await getPreOrderRuntime({ fresh: true });
      if (isPreOrderSchemaIncomplete(preorderRuntime)) {
        throw new Error("Pre-order schema could not be verified");
      }
      if (!preorderRuntime.supported) {
        return NextResponse.json(
          { status: "paid", trackingCode: orderRow.tracking_code },
          { headers: noStoreHeaders },
        );
      }
      const verified = await verifyPaystackTransaction(reference);
      if (verified.status !== "success") {
        throw new Error("Paid balance could not be re-verified");
      }
      await recordVerifiedPaystackPayment(admin, {
        orderId: String(orderRow.id),
        paymentReference: reference,
        amountKobo: verified.amountKobo,
        currency: verified.currency,
      });
      return NextResponse.json(
        { status: "paid", trackingCode: orderRow.tracking_code },
        { headers: noStoreHeaders },
      );
    } catch {
      return NextResponse.json(
        { error: "Could not verify balance payment with Paystack yet." },
        { status: 502, headers: noStoreHeaders },
      );
    }
  }

  if (orderRow.balance_payment_reference !== reference) {
    return NextResponse.json(
      { error: "Reference does not match active balance payment." },
      { status: 409, headers: noStoreHeaders },
    );
  }

  try {
    const verified = await verifyPaystackTransaction(reference);
    if (verified.status === "success") {
      const { data: finalized, error: finalizeError } = await admin.rpc("finalize_paid_paystack_order", {
        p_payment_reference: reference,
        p_amount_kobo: verified.amountKobo,
        p_currency: verified.currency,
      });

      if (finalizeError || !finalized) {
        return NextResponse.json(
          { error: "Could not finalize balance payment." },
          { status: 409, headers: noStoreHeaders },
        );
      }

      // A final balance payment is verified just like the initial payment. The
      // SQL ledger function checks full settlement before confirming snapshots.
      const preorderRuntime = await getPreOrderRuntime({ fresh: true });
      if (isPreOrderSchemaIncomplete(preorderRuntime)) {
        throw new Error("Pre-order schema could not be verified");
      }
      if (preorderRuntime.supported) {
        await recordVerifiedPaystackPayment(admin, {
          orderId: String(orderRow.id),
          paymentReference: reference,
          amountKobo: verified.amountKobo,
          currency: verified.currency,
        });
      }

      return NextResponse.json(
        { status: "paid", trackingCode: orderRow.tracking_code },
        { headers: noStoreHeaders },
      );
    }

    return NextResponse.json(
      { status: verified.status, trackingCode: orderRow.tracking_code },
      { headers: noStoreHeaders },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not verify balance payment with Paystack yet." },
      { status: 502, headers: noStoreHeaders },
    );
  }
}

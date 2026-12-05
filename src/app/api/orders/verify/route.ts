import { NextResponse } from "next/server";
import { isPaystackConfigured, verifyPaystackTransaction } from "@/lib/paystack";
import { getSupabaseAdminClient, verifyAuthenticatedUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
const REFERENCE_PATTERN = /^[a-zA-Z0-9_-]{6,100}$/;

export async function POST(request: Request) {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };

  if (!isPaystackConfigured()) {
    return NextResponse.json(
      { error: "Payment verification is not configured." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const user = await verifyAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to verify your order payment." },
      { status: 401, headers: noStoreHeaders },
    );
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Verification service is unavailable." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  let reference: string;
  try {
    const body = (await request.json()) as { reference?: unknown };
    reference = typeof body?.reference === "string" ? body.reference.trim() : "";
  } catch {
    return NextResponse.json(
      { error: "Invalid verification payload." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  if (!REFERENCE_PATTERN.test(reference)) {
    return NextResponse.json(
      { error: "Invalid payment reference." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const { data: orderRow, error: orderError } = await admin
    .from("orders")
    .select("id,tracking_code,status,payment_status,total_amount_ngn,currency_code")
    .eq("payment_reference", reference)
    .eq("user_id", user.id)
    .maybeSingle();

  if (orderError || !orderRow) {
    return NextResponse.json(
      { error: "Order not found for this account." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  if (orderRow.payment_status === "paid") {
    return NextResponse.json(
      {
        status: "paid",
        orderId: orderRow.id,
        trackingCode: orderRow.tracking_code,
        totalAmountNgn: Number(orderRow.total_amount_ngn),
        currencyCode: String(orderRow.currency_code || "NGN"),
      },
      { headers: noStoreHeaders },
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
          { error: "Payment amount verification failed. Contact support with your reference." },
          { status: 409, headers: noStoreHeaders },
        );
      }

      if ((finalized as { stock_shortfall?: boolean }).stock_shortfall) {
        console.warn("Stock shortfall detected while finalizing paid order", orderRow.id);
      }

      await admin.from("cart_items").delete().eq("user_id", user.id);

      return NextResponse.json(
        {
          status: "paid",
          orderId: orderRow.id,
          trackingCode: orderRow.tracking_code,
          totalAmountNgn: Number(orderRow.total_amount_ngn),
          currencyCode: String(orderRow.currency_code || "NGN"),
        },
        { headers: noStoreHeaders },
      );
    }

    if (verified.status === "failed" || verified.status === "abandoned") {
      await admin.rpc("mark_failed_paystack_order", { p_payment_reference: reference });
      return NextResponse.json(
        {
          status: verified.status,
          orderId: orderRow.id,
          trackingCode: orderRow.tracking_code,
          totalAmountNgn: Number(orderRow.total_amount_ngn),
          currencyCode: String(orderRow.currency_code || "NGN"),
        },
        { headers: noStoreHeaders },
      );
    }

    return NextResponse.json(
      {
        status: "pending",
        orderId: orderRow.id,
        trackingCode: orderRow.tracking_code,
        totalAmountNgn: Number(orderRow.total_amount_ngn),
        currencyCode: String(orderRow.currency_code || "NGN"),
      },
      { headers: noStoreHeaders },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not verify payment status with Paystack yet. Please try again in a moment." },
      { status: 502, headers: noStoreHeaders },
    );
  }
}

import { NextResponse } from "next/server";
import { isPaystackConfigured, verifyPaystackTransaction } from "@/lib/paystack";
import { getPreOrderRuntime } from "@/lib/preorder-support";
import { isPreOrderSchemaIncomplete } from "@/lib/preorder-contract";
import { recordVerifiedPaystackPayment } from "@/lib/preorder-payment";
import { getSupabaseAdminClient, verifyAuthenticatedUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
const REFERENCE_PATTERN = /^[a-zA-Z0-9_-]{6,100}$/;

function formatVerifiedOrderResponse(row: Record<string, unknown>, fallbackPaidNgn?: number) {
  const paymentStatus = String(row.payment_status || "paid");
  const totalAmountNgn = Number(row.total_amount_ngn ?? 0);
  const paymentPlan = row.payment_plan === "pay_on_delivery" ? "pay_on_delivery" : "pay_now";
  const commitmentFeeNgn = Number(row.commitment_fee_ngn ?? 0);
  const amountPaidNgn =
    row.amount_paid_ngn !== undefined && row.amount_paid_ngn !== null
      ? Number(row.amount_paid_ngn)
      : (fallbackPaidNgn ?? totalAmountNgn);
  const balanceDueNgn =
    row.balance_due_ngn !== undefined && row.balance_due_ngn !== null ? Number(row.balance_due_ngn) : 0;

  return {
    status: paymentStatus === "commitment_paid" || paymentStatus === "paid" ? "paid" : paymentStatus,
    paymentStatus,
    paymentPlan,
    orderId: String(row.id),
    trackingCode: String(row.tracking_code || ""),
    totalAmountNgn,
    commitmentFeeNgn,
    amountPaidNgn,
    balanceDueNgn,
    balancePaymentToken: typeof row.balance_payment_token === "string" ? row.balance_payment_token : null,
    deliveryPin: typeof row.delivery_pin === "string" ? row.delivery_pin : "",
    requestTestVideo: Boolean(row.request_test_video),
    promoGiftLabel: typeof row.promo_gift_label === "string" ? row.promo_gift_label : "",
    deliveryState: typeof row.delivery_state === "string" ? row.delivery_state : "",
    deliveryCity: typeof row.delivery_city === "string" ? row.delivery_city : "",
    currencyCode: String(row.currency_code || "NGN"),
  };
}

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
    .select("*")
    .eq("payment_reference", reference)
    .eq("user_id", user.id)
    .maybeSingle();

  if (orderError || !orderRow) {
    return NextResponse.json(
      { error: "Order not found for this account." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  const typedRow = orderRow as Record<string, unknown>;
  const balanceDueNgn = Number(typedRow.balance_due_ngn ?? 0);
  if (
    typedRow.payment_status === "paid" &&
    (!Number.isFinite(balanceDueNgn) || balanceDueNgn !== 0)
  ) {
    return NextResponse.json(
      { error: "This order still has a balance. Complete balance verification before continuing." },
      { status: 409, headers: noStoreHeaders },
    );
  }
  if (typedRow.payment_status === "paid" || typedRow.payment_status === "commitment_paid") {
    // A previous attempt may have finalized the order (including a partial POD
    // commitment) but failed before writing Admin's ledger. Re-verify with
    // Paystack and retry that idempotent write; browser-visible status is not
    // payment evidence. The SQL function records partial evidence without
    // confirming snapshots until the final balance is settled.
    try {
      const preorderRuntime = await getPreOrderRuntime({ fresh: true });
      if (isPreOrderSchemaIncomplete(preorderRuntime)) {
        throw new Error("Pre-order schema could not be verified");
      }
      if (!preorderRuntime.supported) {
        return NextResponse.json(formatVerifiedOrderResponse(typedRow), { headers: noStoreHeaders });
      }
      const verified = await verifyPaystackTransaction(reference);
      if (verified.status !== "success") {
        throw new Error("Paid order payment could not be re-verified");
      }
      await recordVerifiedPaystackPayment(admin, {
        orderId: String(typedRow.id),
        paymentReference: reference,
        amountKobo: verified.amountKobo,
        currency: verified.currency,
      });
      // If a fully paid POD order is retried through this route, also repair a
      // missing final-balance ledger row. The balance route and webhook use the
      // same idempotent RPC, so repeated attempts are safe.
      if (
        typedRow.payment_status === "paid" &&
        typedRow.payment_plan === "pay_on_delivery" &&
        typeof typedRow.balance_payment_reference === "string" &&
        typedRow.balance_payment_reference.trim() &&
        typedRow.balance_payment_reference !== reference
      ) {
        const balanceReference = typedRow.balance_payment_reference.trim();
        if (!REFERENCE_PATTERN.test(balanceReference)) {
          throw new Error("Invalid stored balance reference");
        }
        const balanceVerified = await verifyPaystackTransaction(balanceReference);
        if (balanceVerified.status !== "success") {
          throw new Error("Paid balance could not be re-verified");
        }
        await recordVerifiedPaystackPayment(admin, {
          orderId: String(typedRow.id),
          paymentReference: balanceReference,
          amountKobo: balanceVerified.amountKobo,
          currency: balanceVerified.currency,
        });
      }
      return NextResponse.json(formatVerifiedOrderResponse(typedRow, verified.amountKobo / 100), {
        headers: noStoreHeaders,
      });
    } catch {
      return NextResponse.json(
        { error: "Could not verify payment status with Paystack yet. Please try again in a moment." },
        { status: 502, headers: noStoreHeaders },
      );
    }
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

      // Admin confirms snapshots from its verified-payment ledger. The RPC
      // no-ops for partial POD commitments and is idempotent on retries. An
      // unknown schema is retryable rather than a reason to skip confirmation.
      const preorderRuntime = await getPreOrderRuntime({ fresh: true });
      if (isPreOrderSchemaIncomplete(preorderRuntime)) {
        throw new Error("Pre-order schema could not be verified");
      }
      if (preorderRuntime.supported) {
        await recordVerifiedPaystackPayment(admin, {
          orderId: String(typedRow.id),
          paymentReference: reference,
          amountKobo: verified.amountKobo,
          currency: verified.currency,
        });
      }

      const finalizedObj = finalized as {
        stock_shortfall?: boolean;
        payment_status?: string;
        amount_paid_ngn?: number;
        balance_due_ngn?: number;
      };
      if (finalizedObj.stock_shortfall) {
        console.warn("Stock shortfall detected while finalizing paid order", typedRow.id);
      }

      await admin.from("cart_items").delete().eq("user_id", user.id);

      const mergedRow: Record<string, unknown> = {
        ...typedRow,
        payment_status: finalizedObj.payment_status ?? "paid",
        amount_paid_ngn: finalizedObj.amount_paid_ngn ?? verified.amountKobo / 100,
        balance_due_ngn: finalizedObj.balance_due_ngn ?? typedRow.balance_due_ngn ?? 0,
      };

      return NextResponse.json(formatVerifiedOrderResponse(mergedRow, verified.amountKobo / 100), {
        headers: noStoreHeaders,
      });
    }

    if (verified.status === "failed" || verified.status === "abandoned") {
      await admin.rpc("mark_failed_paystack_order", { p_payment_reference: reference });
      return NextResponse.json(
        {
          status: verified.status,
          orderId: typedRow.id,
          trackingCode: typedRow.tracking_code,
          totalAmountNgn: Number(typedRow.total_amount_ngn),
          currencyCode: String(typedRow.currency_code || "NGN"),
        },
        { headers: noStoreHeaders },
      );
    }

    return NextResponse.json(
      {
        status: "pending",
        orderId: typedRow.id,
        trackingCode: typedRow.tracking_code,
        totalAmountNgn: Number(typedRow.total_amount_ngn),
        currencyCode: String(typedRow.currency_code || "NGN"),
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

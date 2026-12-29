import { NextResponse } from "next/server";
import { isPaystackConfigured, verifyPaystackWebhookSignature } from "@/lib/paystack";
import { getPreOrderRuntime } from "@/lib/preorder-support";
import { isPreOrderSchemaIncomplete } from "@/lib/preorder-contract";
import { recordVerifiedPaystackPayment } from "@/lib/preorder-payment";
import {
  confirmPreorderFeeWithPaystack,
  isPreorderFeeReference,
  markPreorderFeeAttemptFailed,
} from "@/lib/preorder-local-fee";
import { getSupabaseAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
const MAX_WEBHOOK_BYTES = 64_000;

interface PaystackWebhookEvent {
  event?: string;
  data?: {
    reference?: unknown;
    amount?: unknown;
    currency?: unknown;
    status?: unknown;
  };
}

export async function POST(request: Request) {
  if (!isPaystackConfigured()) {
    return NextResponse.json({ error: "Webhook endpoint is not configured." }, { status: 503 });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: "Payload too large." }, { status: 413 });
  }

  const signature = request.headers.get("x-paystack-signature");
  if (!verifyPaystackWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  let payload: PaystackWebhookEvent;
  try {
    payload = JSON.parse(rawBody) as PaystackWebhookEvent;
  } catch {
    return NextResponse.json({ error: "Malformed JSON." }, { status: 400 });
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Database service unavailable." }, { status: 503 });
  }

  const eventType = typeof payload.event === "string" ? payload.event : "";
  const reference = typeof payload.data?.reference === "string" ? payload.data.reference.trim() : "";

  if (!reference) {
    return NextResponse.json({ received: true });
  }

  // Deferred local delivery fee attempts never reach the order finalizer. Their
  // amount is confirmed against Paystack's verify API inside the SQL check.
  if (eventType === "charge.success" || eventType === "charge.failed") {
    let feeLookup: boolean;
    try {
      feeLookup = await isPreorderFeeReference(admin, reference);
    } catch {
      return NextResponse.json({ error: "Could not check payment reference." }, { status: 500 });
    }
    if (feeLookup) {
      if (eventType === "charge.failed") {
        await markPreorderFeeAttemptFailed(admin, reference);
        return NextResponse.json({ received: true });
      }
      try {
        const outcome = await confirmPreorderFeeWithPaystack(admin, reference);
        if (outcome.kind === "pending") {
          // Paystack has not confirmed success yet. Ask for a retry.
          return NextResponse.json({ error: "Payment not yet confirmed." }, { status: 500 });
        }
      } catch (feeError) {
        console.error(
          "Local delivery fee confirmation failed",
          feeError instanceof Error ? feeError.message : "unknown error",
        );
        return NextResponse.json({ error: "Could not record local delivery fee payment." }, { status: 500 });
      }
      return NextResponse.json({ received: true });
    }
  }

  if (eventType === "charge.success") {
    const amountKobo = Number(payload.data?.amount ?? 0);
    const currency = typeof payload.data?.currency === "string" ? payload.data.currency : "NGN";
    if (
      payload.data?.status !== "success" ||
      !Number.isSafeInteger(amountKobo) ||
      amountKobo <= 0 ||
      !currency.trim()
    ) {
      return NextResponse.json({ error: "Invalid payment details." }, { status: 400 });
    }

    const preorderRuntime = await getPreOrderRuntime({ fresh: true });
    if (isPreOrderSchemaIncomplete(preorderRuntime)) {
      // Do not finalize and acknowledge without being able to verify whether a
      // retry must repair the Admin ledger. Paystack will retry this event.
      return NextResponse.json({ error: "Pre-order schema is unavailable." }, { status: 503 });
    }

    const { data: finalized, error } = await admin.rpc("finalize_paid_paystack_order", {
      p_payment_reference: reference,
      p_amount_kobo: amountKobo,
      p_currency: currency,
    });

    if (error || !finalized) {
      console.error("Paystack webhook finalization failed", error?.code || "unknown");
      return NextResponse.json({ error: "Could not finalize order." }, { status: 500 });
    }

    // The signed webhook and existing finalization provide verified evidence.
    // Admin's ledger trigger performs the actual snapshot transition. A ledger
    // failure must not be acknowledged: the next webhook retries the idempotent
    // finalizer and ledger write instead of losing pre-order confirmation.
    if (preorderRuntime.supported) {
      try {
        await recordVerifiedPaystackPayment(admin, {
          paymentReference: reference,
          amountKobo,
          currency,
        });
      } catch (ledgerError) {
        console.error(
          "Paystack webhook ledger write failed",
          ledgerError instanceof Error ? ledgerError.message : "unknown error",
        );
        return NextResponse.json({ error: "Could not record verified payment." }, { status: 500 });
      }
    }

    const result = finalized as { user_id?: string | null; stock_shortfall?: boolean };
    if (result?.stock_shortfall) {
      console.warn("Stock shortfall detected in Paystack webhook for reference", reference);
    }
    if (result?.user_id) {
      await admin.from("cart_items").delete().eq("user_id", result.user_id);
    }
  } else if (eventType === "charge.failed") {
    await admin.rpc("mark_failed_paystack_order", { p_payment_reference: reference });
  }

  return NextResponse.json({ received: true });
}

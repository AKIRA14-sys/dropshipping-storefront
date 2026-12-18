import { NextResponse } from "next/server";
import { isPaystackConfigured, verifyPaystackWebhookSignature } from "@/lib/paystack";
import { markPreOrderItemsConfirmedByReference } from "@/lib/preorder-support";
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

  if (eventType === "charge.success") {
    const amountKobo = Number(payload.data?.amount ?? 0);
    const currency = typeof payload.data?.currency === "string" ? payload.data.currency : "NGN";

    const { data: finalized, error } = await admin.rpc("finalize_paid_paystack_order", {
      p_payment_reference: reference,
      p_amount_kobo: amountKobo,
      p_currency: currency,
    });

    if (error) {
      console.error("Paystack webhook finalization failed", error.code || "unknown");
      return NextResponse.json({ error: "Could not finalize order." }, { status: 500 });
    }

    // Verified payment only (Part 2.5): advance pre-order items to
    // "Pre-Order Confirmed - Waiting for Supplier Order". Idempotent.
    await markPreOrderItemsConfirmedByReference(admin, reference);

    const result = finalized as { user_id?: string | null; stock_shortfall?: boolean } | null;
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

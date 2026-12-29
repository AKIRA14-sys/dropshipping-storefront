import type { SupabaseClient } from "@supabase/supabase-js";

export interface VerifiedPaystackPaymentInput {
  orderId?: string;
  paymentReference: string;
  amountKobo: number;
  currency: string;
}

interface RpcError {
  message?: string;
  code?: string;
}

/**
 * Record verified Paystack evidence for Admin's existing pre-order trigger.
 *
 * The SQL function is service-role-only. It resolves/checks the order and records
 * verified Paystack evidence idempotently, including a partial POD commitment.
 * The confirmation trigger separately requires full settlement and the correct
 * final reference before advancing pre-order snapshots.
 */
export async function recordVerifiedPaystackPayment(
  admin: SupabaseClient,
  input: VerifiedPaystackPaymentInput,
): Promise<void> {
  const paymentReference = input.paymentReference.trim();
  const currency = input.currency.trim().toUpperCase();
  if (!paymentReference || !Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0 || !currency) {
    throw new Error("Invalid verified Paystack payment details");
  }
  if (input.orderId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.orderId)) {
    throw new Error("Invalid order id for verified Paystack payment");
  }

  const result = (await admin.rpc("record_verified_paystack_payment", {
    p_payment_reference: paymentReference,
    p_order_id: input.orderId ?? null,
    p_amount_kobo: input.amountKobo,
    p_currency: currency,
  })) as unknown as { error: RpcError | null };
  if (result.error) throw new Error(result.error.message || "Could not record verified Paystack payment");
}

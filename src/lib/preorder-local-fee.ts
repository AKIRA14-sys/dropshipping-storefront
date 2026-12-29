import "server-only";
import { randomBytes } from "node:crypto";
import { verifyPaystackTransaction } from "@/lib/paystack";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Fee attempt references: nxvlf_ + 24 lowercase hex chars (matches migration 019). */
export const PREORDER_FEE_REFERENCE_PATTERN = /^nxvlf_[a-f0-9]{24}$/;

export function generatePreorderFeeReference(): string {
  return `nxvlf_${randomBytes(12).toString("hex")}`;
}

export type PreorderFeeStatus = "pending" | "requested" | "paid" | "cancelled";

/** The only fee fields a customer may see. Admin notes and supplier data are never selected. */
export interface CustomerPreorderFee {
  status: PreorderFeeStatus;
  amountNgn: number;
  requestedAt: string | null;
  paidAt: string | null;
}

export function toCustomerPreorderFee(row: {
  status: unknown;
  amount_ngn: unknown;
  requested_at?: unknown;
  paid_at?: unknown;
}): CustomerPreorderFee {
  const status = ["pending", "requested", "paid", "cancelled"].includes(String(row.status))
    ? (String(row.status) as PreorderFeeStatus)
    : "pending";
  return {
    status,
    amountNgn: Number(row.amount_ngn ?? 0),
    requestedAt: typeof row.requested_at === "string" ? row.requested_at : null,
    paidAt: typeof row.paid_at === "string" ? row.paid_at : null,
  };
}

export type PreorderFeeConfirmation =
  | { kind: "not_fee" }
  | { kind: "pending"; paystackStatus: string }
  | { kind: "fee"; result: "paid" | "already_recorded" | "duplicate_review"; feeStatus: string };

/**
 * Server-side confirmation for a fee reference. The amount and currency come from
 * Paystack's verify API, never from the webhook body or the browser. The SQL
 * function checks them against the stored fee and is idempotent.
 */
export async function confirmPreorderFeeWithPaystack(
  admin: SupabaseClient,
  reference: string,
): Promise<PreorderFeeConfirmation> {
  if (!PREORDER_FEE_REFERENCE_PATTERN.test(reference)) return { kind: "not_fee" };

  const verified = await verifyPaystackTransaction(reference);
  if (verified.status !== "success") {
    if (verified.status === "failed") await markPreorderFeeAttemptFailed(admin, reference);
    return { kind: "pending", paystackStatus: verified.status };
  }

  const { data, error } = await admin.rpc("nextvo_confirm_preorder_local_fee_payment", {
    p_payment_reference: reference,
    p_amount_kobo: verified.amountKobo,
    p_currency: verified.currency,
  });
  if (error) throw new Error(error.message || "Could not record the local delivery fee payment.");

  const result = data as { kind?: string; result?: string; feeStatus?: string } | null;
  if (!result || result.kind === "not_fee") return { kind: "not_fee" };
  return {
    kind: "fee",
    result: (result.result ?? "already_recorded") as "paid" | "already_recorded" | "duplicate_review",
    feeStatus: String(result.feeStatus ?? ""),
  };
}

/** Only an attempt still awaiting payment can be marked failed. Paid attempts are never changed. */
export async function markPreorderFeeAttemptFailed(admin: SupabaseClient, reference: string): Promise<void> {
  await admin
    .from("preorder_local_fee_payments")
    .update({ status: "failed", failed_at: new Date().toISOString() })
    .eq("payment_reference", reference)
    .eq("status", "initialized");
}

/** True when the reference belongs to a deferred local-fee attempt. */
export async function isPreorderFeeReference(admin: SupabaseClient, reference: string): Promise<boolean> {
  if (!PREORDER_FEE_REFERENCE_PATTERN.test(reference)) return false;
  const { data, error } = await admin
    .from("preorder_local_fee_payments")
    .select("id")
    .eq("payment_reference", reference)
    .maybeSingle();
  if (error) throw new Error("Could not look up local delivery fee reference.");
  return Boolean(data);
}

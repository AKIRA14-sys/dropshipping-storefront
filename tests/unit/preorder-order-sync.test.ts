import { describe, expect, it, vi } from "vitest";
import { recordVerifiedPaystackPayment } from "@/lib/preorder-payment";

const orderId = "11111111-1111-4111-8111-111111111111";

function makeAdmin(error: { message?: string } | null = null) {
  const rpc = vi.fn().mockResolvedValue({ error });
  return { admin: { rpc }, rpc };
}

describe("verified Paystack evidence for Admin pre-order confirmation", () => {
  it("calls the service-role ledger RPC with the verified amount and order", async () => {
    const { admin, rpc } = makeAdmin();
    await recordVerifiedPaystackPayment(admin as never, {
      orderId,
      paymentReference: "pay_ref_1",
      amountKobo: 2_500_000,
      currency: "ngn",
    });
    expect(rpc).toHaveBeenCalledWith("record_verified_paystack_payment", {
      p_payment_reference: "pay_ref_1",
      p_order_id: orderId,
      p_amount_kobo: 2_500_000,
      p_currency: "NGN",
    });
  });

  it("supports reference-only webhook calls without trusting a browser order id", async () => {
    const { admin, rpc } = makeAdmin();
    await recordVerifiedPaystackPayment(admin as never, {
      paymentReference: "pay_ref_webhook",
      amountKobo: 100,
      currency: "NGN",
    });
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_order_id: null });
  });

  it("rejects invalid payment details before writing", async () => {
    const { admin, rpc } = makeAdmin();
    await expect(
      recordVerifiedPaystackPayment(admin as never, {
        orderId,
        paymentReference: "pay_ref_1",
        amountKobo: 0,
        currency: "NGN",
      }),
    ).rejects.toThrow(/invalid/i);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("surfaces ledger failures instead of claiming confirmation", async () => {
    const { admin } = makeAdmin({ message: "ledger unavailable" });
    await expect(
      recordVerifiedPaystackPayment(admin as never, {
        orderId,
        paymentReference: "pay_ref_1",
        amountKobo: 100,
        currency: "NGN",
      }),
    ).rejects.toThrow("ledger unavailable");
  });
});

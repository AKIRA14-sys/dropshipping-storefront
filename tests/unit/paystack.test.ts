import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { paystackSecretKey, verifyPaystackWebhookSignature } from "@/lib/paystack";

describe("Paystack webhook HMAC-SHA512 verification", () => {
  const originalKey = process.env.PAYSTACK_SECRET_KEY;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = originalKey;
  });

  it("accepts only sk_test_ or sk_live_ secret keys", () => {
    process.env.PAYSTACK_SECRET_KEY = "pk_test_not_a_secret";
    expect(paystackSecretKey()).toBeUndefined();

    process.env.PAYSTACK_SECRET_KEY = "sk_test_valid_secret_123";
    expect(paystackSecretKey()).toBe("sk_test_valid_secret_123");
  });

  it("verifies authentic HMAC-SHA512 signatures and rejects tampered payloads", () => {
    process.env.PAYSTACK_SECRET_KEY = "sk_test_webhook_secret_xyz";
    const body = JSON.stringify({ event: "charge.success", data: { reference: "NXV-20261204-ABCD1234" } });
    const validSig = createHmac("sha512", "sk_test_webhook_secret_xyz").update(body, "utf8").digest("hex");

    expect(verifyPaystackWebhookSignature(body, validSig)).toBe(true);
    expect(verifyPaystackWebhookSignature(body + " ", validSig)).toBe(false);
    expect(verifyPaystackWebhookSignature(body, "deadbeef")).toBe(false);
    expect(verifyPaystackWebhookSignature(body, null)).toBe(false);
  });
});

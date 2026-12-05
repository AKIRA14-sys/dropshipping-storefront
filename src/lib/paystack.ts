import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getPromoRuntimeState, getStoreSettings } from "@/lib/store-settings-server";
import { getActiveShippingZones, isSupabaseAdminConfigured } from "@/lib/supabase/server";
import type { CheckoutRuntimeStatus } from "@/types/shipping";

const PAYSTACK_API_BASE = "https://api.paystack.co";

export function paystackSecretKey(): string | undefined {
  const key = process.env.PAYSTACK_SECRET_KEY?.trim();
  return key && key.startsWith("sk_") ? key : undefined;
}

export function isPaystackConfigured(): boolean {
  return Boolean(paystackSecretKey() && isSupabaseAdminConfigured());
}

export async function getCheckoutRuntimeStatus(): Promise<CheckoutRuntimeStatus> {
  const [shippingZones, storeSettings] = await Promise.all([getActiveShippingZones(), getStoreSettings()]);
  const promo = await getPromoRuntimeState(storeSettings);
  const enabled = isPaystackConfigured() && shippingZones.length > 0;
  return {
    enabled,
    currencyCode: "NGN",
    shippingZones,
    storeSettings,
    promo,
  };
}

export function nairaToKobo(amountNgn: number): number {
  return Math.round(amountNgn * 100);
}

export function verifyPaystackWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secretOverride?: string,
): boolean {
  const secret = secretOverride ?? paystackSecretKey();
  if (!secret || !signatureHeader) return false;
  const normalizedHeader = signatureHeader.trim().toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(normalizedHeader)) return false;

  const expectedHex = createHmac("sha512", secret).update(rawBody, "utf8").digest("hex");
  const expectedBuffer = Buffer.from(expectedHex, "hex");
  const providedBuffer = Buffer.from(normalizedHeader, "hex");
  if (expectedBuffer.length !== providedBuffer.length) return false;
  return timingSafeEqual(expectedBuffer, providedBuffer);
}

export interface PaystackInitializeParams {
  email: string;
  amountKobo: number;
  reference: string;
  callbackUrl: string;
  metadata: Record<string, unknown>;
}

export interface PaystackInitializedTransaction {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export async function initializePaystackTransaction(
  params: PaystackInitializeParams,
): Promise<PaystackInitializedTransaction> {
  const secret = paystackSecretKey();
  if (!secret) throw new Error("Paystack is not configured.");

  const response = await fetch(`${PAYSTACK_API_BASE}/transaction/initialize`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: params.email,
      amount: params.amountKobo,
      currency: "NGN",
      reference: params.reference,
      callback_url: params.callbackUrl,
      channels: ["card", "bank", "ussd", "bank_transfer"],
      metadata: params.metadata,
    }),
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: { authorization_url?: string; access_code?: string; reference?: string };
  } | null;

  if (
    !response.ok ||
    payload?.status !== true ||
    typeof payload.data?.authorization_url !== "string" ||
    !payload.data.authorization_url.startsWith("https://")
  ) {
    throw new Error(payload?.message || "Payment initialization failed.");
  }

  return {
    authorizationUrl: payload.data.authorization_url,
    accessCode: String(payload.data.access_code || ""),
    reference: String(payload.data.reference || params.reference),
  };
}

export interface PaystackVerifiedTransaction {
  status: "success" | "failed" | "abandoned" | "pending" | string;
  reference: string;
  amountKobo: number;
  currency: string;
  paidAt: string | null;
}

export async function verifyPaystackTransaction(reference: string): Promise<PaystackVerifiedTransaction> {
  const secret = paystackSecretKey();
  if (!secret) throw new Error("Paystack is not configured.");

  const response = await fetch(
    `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(reference.trim())}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secret}`,
      },
      cache: "no-store",
    },
  );

  const payload = (await response.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: {
      status?: string;
      reference?: string;
      amount?: number;
      currency?: string;
      paid_at?: string | null;
    };
  } | null;

  if (!response.ok || payload?.status !== true || !payload.data) {
    throw new Error(payload?.message || "Could not verify payment status with Paystack.");
  }

  return {
    status: String(payload.data.status || "pending"),
    reference: String(payload.data.reference || reference),
    amountKobo: Number(payload.data.amount ?? 0),
    currency: String(payload.data.currency || "").toUpperCase(),
    paidAt: typeof payload.data.paid_at === "string" ? payload.data.paid_at : null,
  };
}

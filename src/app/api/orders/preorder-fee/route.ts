import { NextResponse } from "next/server";
import {
  generatePreorderFeeReference,
  markPreorderFeeAttemptFailed,
  confirmPreorderFeeWithPaystack,
  PREORDER_FEE_REFERENCE_PATTERN,
  toCustomerPreorderFee,
} from "@/lib/preorder-local-fee";
import { initializePaystackTransaction, isPaystackConfigured, nairaToKobo } from "@/lib/paystack";
import { getSiteUrl, hasConfiguredSiteUrl } from "@/lib/supabase/client";
import { getSupabaseAdminClient, verifyAuthenticatedUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store" };

function originFor(request: Request): string {
  if (hasConfiguredSiteUrl()) return getSiteUrl();
  return new URL(request.url).origin;
}

/** Customer must own the order. Missing and not-owned orders look identical. */
async function ownedOrder(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  orderId: string,
  userId: string,
) {
  const { data } = await admin.from("orders").select("id,user_id").eq("id", orderId).maybeSingle();
  return data && data.user_id === userId ? data : null;
}

export async function GET(request: Request) {
  const user = await verifyAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: NO_STORE });
  const orderId = (new URL(request.url).searchParams.get("orderId") || "").trim();
  if (!UUID_PATTERN.test(orderId)) return NextResponse.json({ error: "Invalid order." }, { status: 400, headers: NO_STORE });
  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Service unavailable." }, { status: 503, headers: NO_STORE });

  if (!(await ownedOrder(admin, orderId, user.id))) {
    return NextResponse.json({ error: "Order not found." }, { status: 404, headers: NO_STORE });
  }
  const { data: fee } = await admin
    .from("preorder_local_fee_requests")
    .select("status,amount_ngn,requested_at,paid_at")
    .eq("order_id", orderId)
    .maybeSingle();
  return NextResponse.json({ fee: fee ? toCustomerPreorderFee(fee) : null }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const user = await verifyAuthenticatedUser(request);
  if (!user || !user.email) {
    return NextResponse.json({ error: "Please sign in to pay." }, { status: 401, headers: NO_STORE });
  }
  if (!isPaystackConfigured()) {
    return NextResponse.json({ error: "Payments are not available right now." }, { status: 503, headers: NO_STORE });
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Service unavailable." }, { status: 503, headers: NO_STORE });

  let orderId: string;
  try {
    const body = (await request.json()) as { orderId?: unknown };
    orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  if (!UUID_PATTERN.test(orderId)) return NextResponse.json({ error: "Invalid order." }, { status: 400, headers: NO_STORE });

  // Amount, owner and state are all checked by the SQL function, from the database.
  const reference = generatePreorderFeeReference();
  const { data, error } = await admin.rpc("nextvo_begin_preorder_local_fee_payment", {
    p_order_id: orderId,
    p_user_id: user.id,
    p_reference: reference,
  });
  if (error) {
    if (error.code === "P0002") {
      return NextResponse.json({ error: "Order not found." }, { status: 404, headers: NO_STORE });
    }
    if (error.code === "23505" || error.code === "22023") {
      return NextResponse.json({ error: error.message }, { status: 409, headers: NO_STORE });
    }
    return NextResponse.json({ error: "Could not start payment. Please try again." }, { status: 500, headers: NO_STORE });
  }

  const started = (data ?? {}) as {
    busy?: boolean;
    reuse?: boolean;
    reference?: string;
    amountNgn?: number;
    authorizationUrl?: string;
  };
  if (started.busy) {
    return NextResponse.json(
      { error: "Your payment link is being prepared. Please try again in a moment." },
      { status: 409, headers: NO_STORE },
    );
  }
  if (started.reuse && started.authorizationUrl && started.reference) {
    return NextResponse.json(
      { authorizationUrl: started.authorizationUrl, reference: started.reference, amountNgn: started.amountNgn },
      { headers: NO_STORE },
    );
  }

  const activeReference = String(started.reference ?? reference);
  try {
    const initialized = await initializePaystackTransaction({
      email: user.email,
      amountKobo: nairaToKobo(Number(started.amountNgn)),
      reference: activeReference,
      callbackUrl: `${originFor(request)}/account/orders/${encodeURIComponent(orderId)}?preorderFee=1`,
      metadata: { order_id: orderId, payment_stage: "preorder_local_delivery_fee" },
    });
    await admin
      .from("preorder_local_fee_payments")
      .update({ authorization_url: initialized.authorizationUrl, access_code: initialized.accessCode })
      .eq("payment_reference", activeReference)
      .eq("status", "initialized");
    return NextResponse.json(
      { authorizationUrl: initialized.authorizationUrl, reference: activeReference, amountNgn: started.amountNgn },
      { status: 201, headers: NO_STORE },
    );
  } catch {
    await markPreorderFeeAttemptFailed(admin, activeReference);
    return NextResponse.json(
      { error: "Could not connect to Paystack right now. No payment was taken. Please try again." },
      { status: 502, headers: NO_STORE },
    );
  }
}

/** Customer return from Paystack: verify the reference server-side for this order. */
export async function PUT(request: Request) {
  const user = await verifyAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: NO_STORE });
  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Service unavailable." }, { status: 503, headers: NO_STORE });

  let orderId: string;
  let reference: string;
  try {
    const body = (await request.json()) as { orderId?: unknown; reference?: unknown };
    orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
    reference = typeof body.reference === "string" ? body.reference.trim() : "";
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  if (!UUID_PATTERN.test(orderId) || !PREORDER_FEE_REFERENCE_PATTERN.test(reference)) {
    return NextResponse.json({ error: "Invalid payment reference." }, { status: 400, headers: NO_STORE });
  }
  if (!(await ownedOrder(admin, orderId, user.id))) {
    return NextResponse.json({ error: "Order not found." }, { status: 404, headers: NO_STORE });
  }
  // The reference must be an attempt for this same order, never another customer's.
  const { data: attempt } = await admin
    .from("preorder_local_fee_payments")
    .select("order_id")
    .eq("payment_reference", reference)
    .maybeSingle();
  if (!attempt || attempt.order_id !== orderId) {
    return NextResponse.json({ error: "Invalid payment reference." }, { status: 400, headers: NO_STORE });
  }

  try {
    const outcome = await confirmPreorderFeeWithPaystack(admin, reference);
    return NextResponse.json({ outcome: outcome.kind === "fee" ? outcome.result : outcome.kind }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "Could not confirm payment yet. Please refresh shortly." }, { status: 502, headers: NO_STORE });
  }
}

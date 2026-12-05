import { NextResponse } from "next/server";
import { getSupabaseAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/server";

export const runtime = "nodejs";
const TRACKING_PATTERN = /^NXV-[A-Z0-9-]{4,32}$/i;

function digitsOnly(value: string): string {
  return value.replace(/\D+/g, "");
}

export async function POST(request?: Request) {
  const noStoreHeaders = { "Cache-Control": "private, no-store" };

  if (!isSupabaseAdminConfigured() || !request) {
    return NextResponse.json(
      { error: "Order tracking service is currently unavailable." },
      { status: 410, headers: noStoreHeaders },
    );
  }

  let trackingCode: string;
  let contact: string;
  try {
    const body = (await request.json()) as { trackingCode?: unknown; contact?: unknown };
    trackingCode = typeof body?.trackingCode === "string" ? body.trackingCode.trim().toUpperCase() : "";
    contact = typeof body?.contact === "string" ? body.contact.trim() : "";
  } catch {
    return NextResponse.json(
      { error: "Enter your NEXTVO tracking code and phone number or email." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  if (!TRACKING_PATTERN.test(trackingCode) || contact.length < 4 || contact.length > 120) {
    return NextResponse.json(
      {
        error:
          "Enter a valid NEXTVO tracking code (e.g. NXV-...) and the phone number or email used on the order.",
      },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Order tracking service is unavailable." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const { data: row, error } = await admin
    .from("orders")
    .select(
      "tracking_code,customer_email,customer_phone,delivery_city,delivery_state,status,payment_status,payment_plan,total_amount_ngn,commitment_fee_ngn,amount_paid_ngn,balance_due_ngn,balance_payment_token,rider_name,rider_phone,promo_gift_label,request_test_video,created_at,order_items(product_name,variant_label,quantity)",
    )
    .eq("tracking_code", trackingCode)
    .maybeSingle();

  if (error || !row) {
    return NextResponse.json(
      { error: "No order matched that tracking code and phone/email. Double-check and try again." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  const storedEmail = String(row.customer_email || "")
    .trim()
    .toLowerCase();
  const storedPhoneDigits = digitsOnly(String(row.customer_phone || ""));
  const inputLower = contact.toLowerCase();
  const inputDigits = digitsOnly(contact);

  const emailMatches = inputLower.includes("@") && storedEmail === inputLower;
  const phoneMatches =
    inputDigits.length >= 4 &&
    storedPhoneDigits.length >= 4 &&
    (storedPhoneDigits.endsWith(inputDigits.slice(-7)) ||
      (inputDigits.length === 4 && storedPhoneDigits.endsWith(inputDigits)));

  if (!emailMatches && !phoneMatches) {
    return NextResponse.json(
      { error: "No order matched that tracking code and phone/email. Double-check and try again." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  const rawItems = Array.isArray(row.order_items) ? row.order_items : [];

  return NextResponse.json(
    {
      trackingCode: String(row.tracking_code),
      status: String(row.status),
      paymentStatus: String(row.payment_status),
      paymentPlan: row.payment_plan === "pay_on_delivery" ? "pay_on_delivery" : "pay_now",
      totalAmountNgn: Number(row.total_amount_ngn ?? 0),
      commitmentFeeNgn: Number(row.commitment_fee_ngn ?? 0),
      amountPaidNgn: Number(row.amount_paid_ngn ?? 0),
      balanceDueNgn: Number(row.balance_due_ngn ?? 0),
      balancePaymentToken: typeof row.balance_payment_token === "string" ? row.balance_payment_token : null,
      deliveryCity: String(row.delivery_city || ""),
      deliveryState: String(row.delivery_state || ""),
      riderName: typeof row.rider_name === "string" ? row.rider_name : "",
      riderPhone: typeof row.rider_phone === "string" ? row.rider_phone : "",
      promoGiftLabel: typeof row.promo_gift_label === "string" ? row.promo_gift_label : "",
      requestTestVideo: Boolean(row.request_test_video),
      createdAt: String(row.created_at),
      items: rawItems.map((item: Record<string, unknown>) => ({
        productName: String(item.product_name || ""),
        variantLabel: typeof item.variant_label === "string" ? item.variant_label : null,
        quantity: Number(item.quantity || 1),
      })),
    },
    { headers: noStoreHeaders },
  );
}

import { NextResponse } from "next/server";
import { getCheckoutRuntimeStatus } from "@/lib/paystack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const status = await getCheckoutRuntimeStatus();
  return NextResponse.json(status, {
    headers: { "Cache-Control": "private, max-age=30" },
  });
}

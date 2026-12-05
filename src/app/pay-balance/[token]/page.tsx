import type { Metadata } from "next";
import { Suspense } from "react";
import { RiderBalanceClient } from "@/components/cart/RiderBalanceClient";

type Params = Promise<{ token: string }>;

export const metadata: Metadata = {
  title: "Pay Delivery Balance · Official NEXTVO QR Checkout",
  description: "Pay your exact remaining NEXTVO order balance safely via Paystack.",
  robots: { index: false, follow: false },
};

export default async function PayBalancePage({ params }: { params: Params }) {
  const { token } = await params;
  return (
    <div className="section-wrap rider-balance-page">
      <Suspense fallback={<p className="checkout-status">Loading official NEXTVO balance page…</p>}>
        <RiderBalanceClient token={token} />
      </Suspense>
    </div>
  );
}

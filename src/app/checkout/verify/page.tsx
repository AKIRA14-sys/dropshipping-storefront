import type { Metadata } from "next";
import { Suspense } from "react";
import { CheckoutVerifyClient } from "@/components/cart/CheckoutVerifyClient";

export const metadata: Metadata = {
  title: "Verify payment",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

export default function CheckoutVerifyPage() {
  return (
    <section className="section-wrap checkout-page app-checkout-page">
      <Suspense
        fallback={
          <p className="checkout-status" role="status">
            Confirming your payment with Paystack…
          </p>
        }
      >
        <CheckoutVerifyClient />
      </Suspense>
    </section>
  );
}

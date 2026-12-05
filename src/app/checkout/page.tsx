import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { CheckoutForm } from "@/components/cart/CheckoutForm";
import { getCheckoutRuntimeStatus } from "@/lib/paystack";

export const metadata: Metadata = {
  title: "Checkout",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

export default async function CheckoutPage() {
  const status = await getCheckoutRuntimeStatus();

  return (
    <section className="section-wrap checkout-page app-checkout-page">
      <Link href="/cart" className="back-link">
        <ArrowLeft size={15} /> Back to cart
      </Link>
      <span className="eyebrow">
        <ShieldCheck size={14} /> {status.enabled ? "SECURE PAYSTACK CHECKOUT" : "CHECKOUT PREVIEW"}
      </span>
      <h1>{status.enabled ? "Complete your order." : "Review your cart."}</h1>
      <p>
        {status.enabled
          ? "Prices and delivery rates are verified on the server before redirecting to Paystack."
          : "This store is not yet accepting orders or payments. No delivery details will be collected here."}
      </p>
      <CheckoutForm status={status} />
    </section>
  );
}

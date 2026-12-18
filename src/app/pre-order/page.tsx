import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, PackageCheck, Ship, Truck } from "lucide-react";

export const metadata: Metadata = {
  title: "How Pre-Orders Work",
  description:
    "How NEXTVO Pre-Order items work: overseas supplier fulfilment, delivery estimates, tracking and confirmations.",
  alternates: { canonical: "/pre-order" },
};

export default function PreOrderInfoPage() {
  return (
    <section className="section-wrap pre-order-info-page">
      <Link href="/shop" className="back-link">
        <ArrowLeft size={15} /> Back to shop
      </Link>
      <span className="eyebrow">
        <Ship size={14} /> PRE-ORDER AT NEXTVO
      </span>
      <h1>How Pre-Orders work</h1>
      <p>
        Some NEXTVO products ship from our overseas suppliers instead of sitting in our Ibadan store. These
        items are clearly marked <strong>PRE-ORDER</strong> everywhere they appear. Here is exactly what to
        expect when you order one.
      </p>

      <div className="pre-order-faq">
        <article>
          <h2>
            <PackageCheck size={17} aria-hidden="true" /> What does Pre-Order mean?
          </h2>
          <p>
            A Pre-Order item is not in local stock. After your payment is confirmed, we order it from our
            overseas supplier on your behalf. When the supplier dispatches it, tracking information is added
            to your order page.
          </p>
        </article>

        <article>
          <h2>
            <Ship size={17} aria-hidden="true" /> How long does delivery take?
          </h2>
          <p>
            Every Pre-Order product shows its own estimated delivery duration (for example, 14–25 days),
            calculated from your purchase date using that product&apos;s configured shipping window. The dates
            shown at checkout and on your order page are <strong>estimates, not guaranteed dates</strong> —
            overseas shipping times can vary.
          </p>
        </article>

        <article>
          <h2>
            <Truck size={17} aria-hidden="true" /> How do I track my Pre-Order?
          </h2>
          <p>
            Your order page in <Link href="/account/orders">My Account</Link> shows a fulfilment timeline with
            the latest verified status. When the supplier dispatches your item, the supplier tracking number
            appears there too. If a Nigerian delivery partner (Speedaf) handles the final leg, its tracking is
            shown separately. We never show tracking information that has not been provided to us.
          </p>
        </article>

        <article>
          <h2>Can I order Pre-Order and in-stock items together?</h2>
          <p>
            Yes. In-stock items ship independently and arrive first; Pre-Order items follow once they arrive
            from overseas. This means your items may arrive separately.
          </p>
        </article>

        <article>
          <h2>What if my Pre-Order is delayed?</h2>
          <p>
            If we become aware of a delay, your order page will show a delay notice and our team will follow
            up with the supplier. You can always message us on WhatsApp from your order page for an update.
          </p>
        </article>
      </div>
    </section>
  );
}

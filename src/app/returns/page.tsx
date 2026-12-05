import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, MessageCircle, RotateCcw, Video } from "lucide-react";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { getStoreSettings } from "@/lib/store-settings-server";

export const metadata: Metadata = {
  title: "Returns & Replacement Policy (3–5 Days)",
  description: "Simple 3–5 days faulty item replacement and return process on NEXTVO.",
};

export default async function ReturnsPage() {
  const settings = await getStoreSettings();
  const whatsappReturnHref = formatWhatsAppHref(
    settings.whatsappNumber,
    "Hello NEXTVO, I want to report a fault on my order within the 3–5 days return window.",
  );

  return (
    <article className="section-wrap content-page">
      <span className="eyebrow">
        {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} DAYS EASY RETURN POLICY
      </span>
      <h1>Simple returns &amp; faulty replacement.</h1>
      <p className="lead">{settings.returnPolicySummary}</p>

      <div className="content-card-grid">
        <div className="content-card">
          <span className="card-num">
            <MessageCircle size={17} />
          </span>
          <h2>1. Message us within {settings.returnWindowDaysMax} days</h2>
          <p>
            If your product arrives faulty or stops working properly, message NEXTVO on WhatsApp{" "}
            <strong>{settings.whatsappNumber}</strong> within {settings.returnWindowDaysMin} to{" "}
            {settings.returnWindowDaysMax} days of delivery.
          </p>
        </div>

        <div className="content-card">
          <span className="card-num">
            <Video size={17} />
          </span>
          <h2>2. Send a short fault video</h2>
          <p>
            Send a short clear WhatsApp video showing the issue alongside your NEXTVO Tracking Code and clean
            original box.
          </p>
        </div>

        <div className="content-card">
          <span className="card-num">
            <RotateCcw size={17} />
          </span>
          <h2>3. Fast replacement or return</h2>
          <p>
            {settings.ownerName}&apos;s team confirms the fault quickly and arranges a tested replacement or
            refund—no hard paperwork or long stories.
          </p>
        </div>
      </div>

      <section className="policy-section">
        <h2>Good to know</h2>
        <p>
          <CheckCircle2 size={15} aria-hidden="true" /> Keep the original packaging and included
          cables/manuals clean during your first {settings.returnWindowDaysMax} days. Physical breakage or
          water damage after delivery is not covered as a factory fault.
        </p>
      </section>

      <div className="checkout-actions">
        <a
          href={whatsappReturnHref}
          target="_blank"
          rel="noopener noreferrer"
          className="button whatsapp-solid-btn"
        >
          <MessageCircle size={16} aria-hidden="true" /> Start Return on WhatsApp ({settings.whatsappNumber})
        </a>
        <Link href="/track" className="button button-outline">
          Track My Order
        </Link>
      </div>
    </article>
  );
}

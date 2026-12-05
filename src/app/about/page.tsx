import type { Metadata } from "next";
import Link from "next/link";
import { BadgeCheck, MapPin, MessageCircle, ShieldCheck, Truck } from "lucide-react";
import { storeName } from "@/config/store";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { getStoreSettings } from "@/lib/store-settings-server";

export const metadata: Metadata = {
  title: `About ${storeName}`,
  description: `Meet ${storeName} — an honest Ibadan-based online store delivering across Nigeria.`,
};

export default async function AboutPage() {
  const settings = await getStoreSettings();
  const whatsappHref = formatWhatsAppHref(settings.whatsappNumber, `Hello ${settings.ownerName} at NEXTVO!`);

  return (
    <article className="section-wrap content-page">
      <span className="eyebrow">MEET {storeName} · IBADAN, NIGERIA</span>
      <h1>Honest products, clear Naira prices, fast Ibadan &amp; nationwide delivery.</h1>
      <p className="lead">
        <strong>{storeName}</strong> is an Ibadan-based general online store run by{" "}
        <strong>{settings.ownerName}</strong> from <strong>{settings.storeLocation}</strong>. Whether you need
        phone accessories, power banks, chargers, smartwatches, earphones, fashion, or everyday home items, we
        inspect items carefully before dispatch and reply fast on WhatsApp with a real human.
      </p>

      <div className="content-card-grid">
        <div className="content-card">
          <span className="card-num">
            <BadgeCheck size={17} />
          </span>
          <h2>Real human support</h2>
          <p>
            Run by <strong>{settings.ownerName}</strong> ({settings.storeLocation}). Message{" "}
            <strong>{settings.whatsappNumber}</strong> on WhatsApp during {settings.workingHours} and get a
            real, fast answer.
          </p>
        </div>

        <div className="content-card">
          <span className="card-num">
            <ShieldCheck size={17} />
          </span>
          <h2>Safe payment options</h2>
          <p>
            Choose <strong>Pay Now</strong> or <strong>Pay on Delivery</strong> (with our Paystack QR balance
            system in Ibadan / Oyo State). All payments run safely through Paystack under{" "}
            <strong>{storeName}</strong>.
          </p>
        </div>

        <div className="content-card">
          <span className="card-num">
            <Truck size={17} />
          </span>
          <h2>Faster Ibadan delivery</h2>
          <p>
            {settings.ibadanSameDayNote} {settings.outsideIbadanDeliveryNote} Plus a simple{" "}
            {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} days faulty replacement guarantee.
          </p>
        </div>
      </div>

      <p className="lead">
        <MapPin size={16} aria-hidden="true" /> Dispatch Hub: <strong>{settings.storeLocation}</strong>
      </p>

      <div className="checkout-actions">
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="button whatsapp-solid-btn"
        >
          <MessageCircle size={16} aria-hidden="true" /> Chat {settings.ownerName} on WhatsApp
        </a>
        <Link href="/shop" className="button button-dark">
          Explore Store
        </Link>
      </div>
    </article>
  );
}

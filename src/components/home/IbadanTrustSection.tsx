import Link from "next/link";
import {
  BadgeCheck,
  Clock,
  Eye,
  Lock,
  MapPin,
  MessageCircle,
  QrCode,
  RotateCcw,
  ShieldCheck,
  Truck,
  Video,
} from "lucide-react";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { formatPrice } from "@/lib/utils";
import type { StoreSettings } from "@/types/store-settings";

export function IbadanTrustSection({ settings }: { settings: StoreSettings }) {
  const whatsappHref = formatWhatsAppHref(
    settings.whatsappNumber,
    `Hello ${settings.ownerName} at NEXTVO, I have a quick question before ordering.`,
  );

  return (
    <section className="section-wrap nextvo-trust-section" aria-labelledby="nextvo-trust-heading">
      <div className="nextvo-trust-shell">
        <div className="nextvo-trust-header">
          <div className="nextvo-trust-intro">
            <span className="eyebrow">HONEST IBADAN BUSINESS · BUILT FOR REAL NIGERIAN BUYERS</span>
            <h2 id="nextvo-trust-heading">Why Nigerians shop on NEXTVO without fear</h2>
            <p>
              NEXTVO is a proud Ibadan store run by <strong>{settings.ownerName}</strong> from{" "}
              <strong>{settings.storeLocation}</strong>. We test items carefully before dispatch, reply fast
              on WhatsApp with a real human (never a bot), and give you safe ways to pay.
            </p>
          </div>

          <div className="nextvo-owner-card">
            <div className="nextvo-owner-badge">
              <BadgeCheck size={18} aria-hidden="true" /> Verified Store Details
            </div>
            <ul className="nextvo-owner-list">
              <li>
                <strong>Store & Owner:</strong> NEXTVO · Run by {settings.ownerName}
              </li>
              <li>
                <MapPin size={14} aria-hidden="true" /> <strong>Base:</strong> {settings.storeLocation}
              </li>
              <li>
                <MessageCircle size={14} aria-hidden="true" /> <strong>WhatsApp:</strong>{" "}
                {settings.whatsappNumber}
              </li>
              <li>
                <Clock size={14} aria-hidden="true" /> <strong>Hours:</strong> {settings.workingHours}
              </li>
            </ul>
            <div className="nextvo-owner-actions">
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="button whatsapp-solid-btn"
              >
                <MessageCircle size={16} aria-hidden="true" /> Chat {settings.ownerName} on WhatsApp
              </a>
              <Link href="/track" className="button button-outline">
                Track an Order
              </Link>
            </div>
          </div>
        </div>

        <div className="nextvo-trust-grid">
          <article className="nextvo-trust-card">
            <span className="nextvo-trust-icon">
              <QrCode size={20} aria-hidden="true" />
            </span>
            <h3>Pay Now or Pay on Delivery</h3>
            <p>
              In Ibadan / Oyo State, confirm Pay on Delivery with just a{" "}
              <strong>{formatPrice(settings.commitmentFeeIbadanNgn, "NGN")}</strong> commitment fee
              (subtracted from your total!). Pay the remaining balance when our rider arrives via Paystack QR
              code or cash.
            </p>
          </article>

          <article className="nextvo-trust-card">
            <span className="nextvo-trust-icon">
              <Eye size={20} aria-hidden="true" />
            </span>
            <h3>Inspect Before Paying Balance</h3>
            <p>
              No &ldquo;what I ordered vs. what I got.&rdquo; When our Ibadan rider reaches you, check your
              package first before scanning the official NEXTVO QR code to complete your balance.
            </p>
          </article>

          <article className="nextvo-trust-card">
            <span className="nextvo-trust-icon">
              <Lock size={20} aria-hidden="true" />
            </span>
            <h3>100% Paystack Secured</h3>
            <p>
              Pay safely with ATM Card, Paystack One-Time Bank Transfer, or USSD. Every payment shows{" "}
              <strong>NEXTVO</strong>—your card & bank details stay encrypted with Paystack.
            </p>
          </article>

          <article className="nextvo-trust-card">
            <span className="nextvo-trust-icon">
              <Truck size={20} aria-hidden="true" />
            </span>
            <h3>Same-Day Ibadan Delivery</h3>
            <p>
              {settings.ibadanSameDayNote} {settings.outsideIbadanDeliveryNote} Faster than waiting 4 days!
            </p>
          </article>

          <article className="nextvo-trust-card">
            <span className="nextvo-trust-icon">
              <Video size={20} aria-hidden="true" />
            </span>
            <h3>Tested-Before-Dispatch Video</h3>
            <p>
              Tick <em>&ldquo;Send test video on WhatsApp&rdquo;</em> at checkout and we will send a quick
              video of your exact item working with your name on the pack before the rider leaves.
            </p>
          </article>

          <article className="nextvo-trust-card">
            <span className="nextvo-trust-icon">
              <RotateCcw size={20} aria-hidden="true" />
            </span>
            <h3>
              {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} Days Easy Return
            </h3>
            <p>
              Faulty item? Message <strong>{settings.whatsappNumber}</strong> on WhatsApp within{" "}
              {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} days with a short video of the
              fault and we arrange a replacement or return—no stress.
            </p>
          </article>
        </div>

        <div className="nextvo-paystack-explainer">
          <ShieldCheck size={18} aria-hidden="true" />
          <p>
            <strong>Safe Payment Guarantee:</strong> Whether paying full amount or a{" "}
            {formatPrice(settings.commitmentFeeIbadanNgn, "NGN")} commitment fee, you always pay on an
            official <strong>NEXTVO Paystack</strong> checkout screen (Card, Temporary Transfer Account, or
            USSD)—never random personal bank accounts.
          </p>
        </div>
      </div>
    </section>
  );
}

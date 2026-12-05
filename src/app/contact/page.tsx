import type { Metadata } from "next";
import { ArrowUpRight, Clock, Mail, MapPin, MessageCircle } from "lucide-react";
import { InfoPageCta } from "@/components/ui/InfoPageCta";
import { socialLinks, supportEmail } from "@/config/store";
import { formatWhatsAppHref } from "@/lib/store-settings";
import { getStoreSettings } from "@/lib/store-settings-server";

export const metadata: Metadata = {
  title: "Contact NEXTVO",
  description: "Chat with NEXTVO on WhatsApp for fast human support, orders, and tracking.",
};

export default async function ContactPage() {
  const settings = await getStoreSettings();
  const whatsappHref = formatWhatsAppHref(
    settings.whatsappNumber,
    `Hello ${settings.ownerName} at NEXTVO, I need help with an order / product enquiry.`,
  );

  return (
    <article className="section-wrap content-page">
      <span className="eyebrow">CUSTOMER SUPPORT · FAST HUMAN REPLY</span>
      <h1>Chat with NEXTVO.</h1>
      <p className="lead">
        Have a question before ordering, want a pre-dispatch video, or checking on your delivery? Message{" "}
        <strong>{settings.ownerName}</strong> and the NEXTVO team directly on WhatsApp—real human replies, not
        a robot.
      </p>

      <div className="contact-card">
        <span className="contact-icon">
          <MessageCircle size={20} />
        </span>
        <div>
          <strong>WhatsApp Fast Support ({settings.whatsappNumber})</strong>
          <p>
            <MapPin size={14} aria-hidden="true" /> {settings.storeLocation} ·{" "}
            <Clock size={14} aria-hidden="true" /> {settings.workingHours}
          </p>
          <a
            className="button whatsapp-solid-btn"
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            <MessageCircle size={16} aria-hidden="true" /> Chat on WhatsApp ({settings.whatsappNumber})
          </a>
        </div>
      </div>

      {supportEmail && (
        <div className="contact-card">
          <span className="contact-icon">
            <Mail size={20} />
          </span>
          <div>
            <strong>Email Support</strong>
            <p>Prefer email? Reach our inbox anytime.</p>
            <a className="button button-outline" href={`mailto:${supportEmail}`}>
              {supportEmail}
            </a>
          </div>
        </div>
      )}

      {socialLinks.length > 0 && (
        <section className="policy-section" aria-label="Official social channels">
          <h2>Official social profiles</h2>
          <div className="contact-social-links">
            {socialLinks.map((social) => (
              <a
                key={social.label}
                className="button button-outline"
                href={social.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {social.label} <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            ))}
          </div>
        </section>
      )}
      <InfoPageCta />
    </article>
  );
}

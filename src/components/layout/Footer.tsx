import Link from "next/link";
import { ArrowUpRight, CreditCard, Mail, MapPin, MessageCircle, QrCode, ShieldCheck } from "lucide-react";
import { StoreLogo } from "@/components/layout/Logo";
import { socialLinks, storeName, supportEmail } from "@/config/store";
import { DEFAULT_STORE_SETTINGS, formatWhatsAppHref } from "@/lib/store-settings";
import type { StoreSettings } from "@/types/store-settings";

export function SiteFooter({ settings = DEFAULT_STORE_SETTINGS }: { settings?: StoreSettings }) {
  const whatsappHref = formatWhatsAppHref(
    settings.whatsappNumber,
    "Hello NEXTVO, I have a question about your store.",
  );

  return (
    <footer className="site-footer app-footer retail-footer">
      <div className="app-footer-inner retail-footer-inner">
        <div className="retail-footer-grid">
          <div className="app-footer-brand retail-footer-brand-col">
            <StoreLogo variant="dark" />
            <p>
              General Nigerian online store run by <strong>{settings.ownerName}</strong> from{" "}
              <strong>{settings.storeLocation}</strong>. Clear Naira prices, fast Ibadan dispatch &amp;
              nationwide delivery.
            </p>
            <a className="footer-contact" href={whatsappHref} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={14} aria-hidden="true" />
              WhatsApp: {settings.whatsappNumber}
            </a>
            <span className="footer-contact">
              <MapPin size={14} aria-hidden="true" />
              {settings.storeLocation}
            </span>
            {supportEmail && (
              <a className="footer-contact" href={`mailto:${supportEmail}`}>
                <Mail size={14} />
                {supportEmail}
              </a>
            )}
            {socialLinks.length > 0 && (
              <div className="footer-social-links" aria-label="Social media profiles">
                {socialLinks.map((social) => (
                  <a key={social.label} href={social.href} target="_blank" rel="noopener noreferrer">
                    {social.label} <ArrowUpRight size={13} aria-hidden="true" />
                  </a>
                ))}
              </div>
            )}
          </div>

          <nav className="retail-footer-col" aria-label="Shop">
            <h3>Shop</h3>
            <Link href="/shop">All Products</Link>
            <Link href="/explore">All Departments</Link>
            <Link href="/new-arrivals">New Arrivals</Link>
            <Link href="/offers">Deals &amp; Offers</Link>
          </nav>

          <nav className="retail-footer-col" aria-label="Orders & Account">
            <h3>Orders &amp; Account</h3>
            <Link href="/track">Track My Order</Link>
            <Link href="/account">Account Overview</Link>
            <Link href="/account/orders">Order History &amp; Receipts</Link>
            <Link href="/cart">Shopping Bag</Link>
            <Link href="/account/addresses">Delivery Addresses</Link>
          </nav>

          <nav className="retail-footer-col" aria-label="Customer Care">
            <h3>Customer Care</h3>
            <Link href="/shipping">Ibadan &amp; Nationwide Delivery</Link>
            <Link href="/returns">
              {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} Days Return Policy
            </Link>
            <Link href="/about">About NEXTVO ({settings.ownerName})</Link>
            <Link href="/faq">Help &amp; FAQs</Link>
            <Link href="/contact">Contact Us</Link>
          </nav>
        </div>

        <div className="retail-footer-payments">
          <span className="payment-pill">
            <ShieldCheck size={14} /> Paystack Secured
          </span>
          <span className="payment-pill">
            <QrCode size={14} /> Pay on Delivery (Ibadan QR)
          </span>
          <span className="payment-pill">
            <CreditCard size={14} /> ATM Card
          </span>
          <span className="payment-pill">Bank Transfer</span>
          <span className="payment-pill">USSD</span>
        </div>

        <div className="app-footer-bottom retail-footer-bottom">
          <span>
            © {new Date().getFullYear()} {storeName} · Operated by {settings.ownerName} (
            {settings.storeLocation}).
          </span>
          <div className="retail-footer-legal">
            <Link href="/privacy">Privacy Policy</Link>
            <Link href="/terms">Terms of Service</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}

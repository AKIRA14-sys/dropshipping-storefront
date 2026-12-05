import Link from "next/link";
import { ArrowUpRight, CreditCard, Mail, ShieldCheck } from "lucide-react";
import { StoreLogo } from "@/components/layout/Logo";
import { socialLinks, storeName, supportEmail } from "@/config/store";

export function SiteFooter() {
  return (
    <footer className="site-footer app-footer retail-footer">
      <div className="app-footer-inner retail-footer-inner">
        <div className="retail-footer-grid">
          <div className="app-footer-brand retail-footer-brand-col">
            <StoreLogo variant="dark" />
            <p>
              Your everyday online store for tech, fashion, home appliances, beauty and lifestyle essentials
              across Nigeria.
            </p>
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
            <Link href="/offers">Deals & Offers</Link>
          </nav>

          <nav className="retail-footer-col" aria-label="My Account">
            <h3>My Account</h3>
            <Link href="/account">Account Overview</Link>
            <Link href="/account/orders">Order History</Link>
            <Link href="/cart">Shopping Cart</Link>
            <Link href="/cart?view=saved">Saved Wishlist</Link>
            <Link href="/account/addresses">Delivery Addresses</Link>
          </nav>

          <nav className="retail-footer-col" aria-label="Customer Care">
            <h3>Customer Care</h3>
            <Link href="/shipping">Shipping & Delivery</Link>
            <Link href="/returns">Returns & Refunds</Link>
            <Link href="/faq">Help & FAQs</Link>
            <Link href="/contact">Contact Us</Link>
            <Link href="/policies">Store Policies</Link>
          </nav>
        </div>

        <div className="retail-footer-payments">
          <span className="payment-pill">
            <ShieldCheck size={14} /> Paystack Verified
          </span>
          <span className="payment-pill">
            <CreditCard size={14} /> Debit & Credit Cards
          </span>
          <span className="payment-pill">Bank Transfer</span>
          <span className="payment-pill">USSD</span>
        </div>

        <div className="app-footer-bottom retail-footer-bottom">
          <span>
            © {new Date().getFullYear()} {storeName}. All rights reserved.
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

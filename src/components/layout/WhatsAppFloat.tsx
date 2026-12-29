"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { formatWhatsAppHref } from "@/lib/store-settings";

/**
 * Shop flows keep one primary action (Shop, Add to bag, Buy now, Checkout). The floating
 * WhatsApp bubble is hidden there so it never competes with those buttons. It stays on
 * support pages (track, returns, account orders, and the rest).
 */
export function isWhatsAppHiddenOnRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  return (
    pathname === "/" ||
    pathname === "/shop" ||
    pathname.startsWith("/shop/") ||
    pathname.startsWith("/products/") ||
    pathname === "/cart" ||
    pathname.startsWith("/cart/")
  );
}

export function WhatsAppFloat({ whatsappNumber }: { whatsappNumber: string }) {
  const pathname = usePathname();
  const [message, setMessage] = useState("Hello NEXTVO, I want to make an enquiry / place an order.");
  const hidden = isWhatsAppHiddenOnRoute(pathname);

  useEffect(() => {
    if (pathname.startsWith("/products/")) {
      const heading = document.querySelector(".detail-copy h1")?.textContent?.trim();
      const price = document.querySelector(".detail-price strong")?.textContent?.trim();
      if (heading) {
        setMessage(
          `Hello NEXTVO, I want to order ${heading}${price ? ` (${price})` : ""}. Is it available for fast delivery?`,
        );
        return;
      }
    }
    if (pathname.startsWith("/track") || pathname.startsWith("/account/orders")) {
      setMessage("Hello NEXTVO, please I want to check the status of my order.");
      return;
    }
    if (pathname.startsWith("/returns")) {
      setMessage("Hello NEXTVO, I need help with a 3–5 day return or replacement.");
      return;
    }
    setMessage("Hello NEXTVO, I want to make an enquiry / place an order.");
  }, [pathname]);

  const href = formatWhatsAppHref(whatsappNumber, message);

  if (hidden) return null;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="whatsapp-float-btn"
      aria-label={`Chat with NEXTVO on WhatsApp (${whatsappNumber})`}
    >
      <span className="whatsapp-float-icon" aria-hidden="true">
        <MessageCircle size={22} strokeWidth={2.2} />
      </span>
      <span className="whatsapp-float-copy">
        <strong>WhatsApp NEXTVO</strong>
        <small>Fast human reply · {whatsappNumber}</small>
      </span>
    </a>
  );
}

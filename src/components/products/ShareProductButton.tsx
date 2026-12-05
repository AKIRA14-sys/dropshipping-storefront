"use client";

import { useState } from "react";
import { Check, Link2, Share2 } from "lucide-react";

export function ShareProductButton({ productName, slug }: { productName: string; slug: string }) {
  const [copied, setCopied] = useState(false);

  function getProductUrl() {
    if (typeof window === "undefined") return `/products/${slug}`;
    return `${window.location.origin}/products/${slug}`;
  }

  async function handleShare() {
    const url = getProductUrl();
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: productName, text: `Check out ${productName}`, url });
        return;
      } catch {
        // user cancelled or unsupported — fall back to copy
      }
    }
    await handleCopy();
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(getProductUrl());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  }

  function handleWhatsApp() {
    const url = getProductUrl();
    const text = encodeURIComponent(`Check out ${productName}: ${url}`);
    window.open(`https://wa.me/?text=${text}`, "_blank", "noopener,noreferrer");
  }

  return (
    <div className="pdp-share-bar" aria-label="Share product">
      <button type="button" className="pdp-share-pill" onClick={() => void handleShare()}>
        <Share2 size={14} aria-hidden="true" /> Share
      </button>
      <button type="button" className="pdp-share-pill pdp-share-whatsapp" onClick={handleWhatsApp}>
        WhatsApp
      </button>
      <button type="button" className="pdp-share-pill" onClick={() => void handleCopy()}>
        {copied ? (
          <>
            <Check size={14} aria-hidden="true" /> Copied!
          </>
        ) : (
          <>
            <Link2 size={14} aria-hidden="true" /> Copy link
          </>
        )}
      </button>
    </div>
  );
}

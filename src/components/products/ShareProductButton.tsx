"use client";

import { useState } from "react";
import { toString as qrToString } from "qrcode";
import { Check, Link2, QrCode, Share2 } from "lucide-react";

export function ShareProductButton({ productName, slug }: { productName: string; slug: string }) {
  const [copied, setCopied] = useState(false);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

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

  async function handleToggleQr() {
    if (qrOpen) {
      setQrOpen(false);
      return;
    }
    setQrOpen(true);
    if (!qrSvg) {
      try {
        // The QR encodes the public product URL only — never private data.
        const svg = await qrToString(getProductUrl(), {
          type: "svg",
          margin: 1,
          width: 168,
          color: { dark: "#0f172a", light: "#ffffff" },
        });
        setQrSvg(svg);
      } catch {
        setQrSvg(null);
        setQrOpen(false);
      }
    }
  }

  return (
    <div className="pdp-share-bar" aria-label="Share product">
      <button
        type="button"
        className="pdp-share-pill"
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        onClick={() => setMenuOpen((open) => !open)}
      >
        <Share2 size={14} aria-hidden="true" /> Share
      </button>
      {menuOpen && (
        <div className="pdp-share-menu" role="menu">
          {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
            <button type="button" role="menuitem" onClick={() => void handleShare()}>
              Share…
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => void handleCopy()}>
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
          <button type="button" role="menuitem" onClick={handleWhatsApp}>
            WhatsApp
          </button>
          <button type="button" role="menuitem" aria-expanded={qrOpen} onClick={() => void handleToggleQr()}>
            <QrCode size={14} aria-hidden="true" /> QR code
          </button>
        </div>
      )}
      {qrOpen && (
        <div className="pdp-share-qr-panel">
          {qrSvg ? (
            <div
              className="pdp-share-qr"
              role="img"
              aria-label={`QR code for ${productName}`}
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
          ) : (
            <p className="pdp-share-qr-loading" role="status">
              Preparing QR code…
            </p>
          )}
          <p className="pdp-share-qr-caption">Scan to open this product</p>
        </div>
      )}
    </div>
  );
}

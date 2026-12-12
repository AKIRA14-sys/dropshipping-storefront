"use client";

import { useEffect } from "react";

/**
 * Stage 1 motion runtime — one tiny, dependency-free client component that
 * powers the two pieces of the motion system which genuinely need JavaScript:
 *
 *  1. Off-screen pausing: floating featured product loops only run while their
 *     section is near the viewport (`.is-motion-inview` on `[data-float-section]`
 *     wrappers). Everything else about the float is plain CSS.
 *
 *  2. Add-to-cart feedback: listens for the existing
 *     `storefront:cart-item-added` event (dispatched by AddToCartButton only
 *     after the cart operation succeeded) and (a) bumps the cart icons and
 *     (b) flies a small product thumbnail from the tapped button to the cart.
 *     The event carries no authority over the cart itself — cart state,
 *     guest/account sync and the drawer stay exactly as they were.
 *
 * No animation loops, no libraries. One layout read and one CSS transition per
 * add. Reduced-motion users get neither the loop nor the flight.
 */

interface CartItemAddedDetail {
  productName?: string;
  imageUrl?: string | null;
  originRect?: { left: number; top: number; width: number; height: number } | null;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function bumpCartIcons() {
  const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-cart-bump]"));
  for (const target of targets) {
    // Skip display:none targets (e.g. bottom nav on desktop).
    if (target.getClientRects().length === 0) continue;
    target.classList.remove("is-cart-bumping");
    // Force a reflow so consecutive adds replay the animation.
    void target.offsetWidth;
    target.classList.add("is-cart-bumping");
    window.setTimeout(() => target.classList.remove("is-cart-bumping"), 700);
  }
}

function flyToCart(origin: CartItemAddedDetail["originRect"], imageUrl?: string | null) {
  if (!origin || !imageUrl || prefersReducedMotion()) return;
  const cartTarget = Array.from(document.querySelectorAll<HTMLElement>("[data-cart-bump]")).find(
    (target) => target.getClientRects().length > 0,
  );
  if (!cartTarget) return;
  const targetRect = cartTarget.getBoundingClientRect();

  const fly = document.createElement("img");
  fly.src = imageUrl;
  fly.alt = "";
  fly.className = "cart-fly-img";
  fly.setAttribute("aria-hidden", "true");
  const startSize = Math.max(44, Math.min(64, origin.width || 56));
  fly.style.width = `${startSize}px`;
  fly.style.height = `${startSize}px`;
  fly.style.left = `${origin.left}px`;
  fly.style.top = `${origin.top}px`;
  document.body.appendChild(fly);

  const dx = targetRect.left + targetRect.width / 2 - (origin.left + startSize / 2);
  const dy = targetRect.top + targetRect.height / 2 - (origin.top + startSize / 2);

  window.requestAnimationFrame(() => {
    fly.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(0.12)`;
    fly.style.opacity = "0.15";
  });
  window.setTimeout(() => fly.remove(), 700);
}

export function MotionRuntime() {
  useEffect(() => {
    // --- Floating section off-screen gate -------------------------------
    const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-float-section]"));
    let observer: IntersectionObserver | null = null;
    if (sections.length && "IntersectionObserver" in window && !prefersReducedMotion()) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            entry.target.classList.toggle("is-motion-inview", entry.isIntersecting);
          }
        },
        { rootMargin: "120px 0px", threshold: 0 },
      );
      for (const section of sections) observer.observe(section);
    }

    // --- Add-to-cart feedback -------------------------------------------
    function onItemAdded(event: Event) {
      if (prefersReducedMotion()) return;
      const detail = (event as CustomEvent<CartItemAddedDetail>).detail;
      bumpCartIcons();
      flyToCart(detail?.originRect ?? null, detail?.imageUrl ?? null);
    }
    window.addEventListener("storefront:cart-item-added", onItemAdded);

    return () => {
      observer?.disconnect();
      window.removeEventListener("storefront:cart-item-added", onItemAdded);
    };
  }, []);

  return null;
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Flame,
  Grid2X2,
  Heart,
  PackageCheck,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Truck,
  UserRound,
} from "lucide-react";
import type { Category } from "@/types/category";
import { useCart } from "@/context/CartContext";
import { useWishlist } from "@/context/WishlistContext";
import { Navigation } from "@/components/layout/Navigation";
import { MobileMenu } from "@/components/layout/MobileMenu";
import { StoreLogo } from "@/components/layout/Logo";
import { HeaderSearch } from "@/components/layout/HeaderSearch";
import { CameraSearchButton } from "@/components/camera/CameraSearch";

export function SiteHeader({ categories }: { categories: Category[] }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const { itemCount } = useCart();
  const { count: wishlistCount } = useWishlist();

  useEffect(() => {
    if (!menuOpen) return;
    const triggerButton = triggerRef.current;
    const drawer = document.getElementById("navigation-drawer");
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.requestAnimationFrame(() => drawer?.querySelector<HTMLElement>(".drawer-close")?.focus());

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (event.key !== "Tab" || !drawer) return;
      const focusable = Array.from(
        drawer.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), summary, input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      triggerButton?.focus({ preventScroll: true });
    };
  }, [menuOpen]);

  function handleCartClick(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      pathname === "/cart" ||
      pathname === "/checkout"
    ) {
      return;
    }
    event.preventDefault();
    window.dispatchEvent(new CustomEvent("storefront:open-cart-drawer"));
  }

  return (
    <header className="site-header app-site-header">
      <div className="retail-topbar">
        <div className="retail-topbar-inner">
          <div className="retail-topbar-promises">
            <span>
              <ShieldCheck size={13} aria-hidden="true" /> Verified Paystack Checkout
            </span>
            <span className="topbar-divider" aria-hidden="true">
              ·
            </span>
            <span className="topbar-secondary-promise">
              <Truck size={13} aria-hidden="true" /> Statewide Delivery Across Nigeria
            </span>
          </div>
          <nav className="retail-topbar-links" aria-label="Customer service shortcuts">
            <Link href="/track">
              <PackageCheck size={13} aria-hidden="true" /> Track Order
            </Link>
            <Link href="/shipping">Shipping</Link>
            <Link href="/faq">Help & FAQs</Link>
          </nav>
        </div>
      </div>

      <div className="header-main app-header-main">
        <div className="header-brand-cluster">
          <MobileMenu buttonRef={triggerRef} open={menuOpen} onToggle={() => setMenuOpen((open) => !open)} />
          <StoreLogo variant="dark" />
        </div>

        <div className="app-header-search">
          <HeaderSearch />
        </div>

        <div className="header-actions app-header-actions">
          <CameraSearchButton />
          <Link className="header-action-link app-header-me" href="/account" aria-label="Account">
            <UserRound size={19} strokeWidth={1.9} />
            <span>Account</span>
          </Link>
          <Link
            className="header-action-link app-header-wishlist"
            href="/cart?view=saved"
            aria-label={`Saved items, ${wishlistCount} saved`}
          >
            <Heart size={19} strokeWidth={1.9} />
            <span>Saved</span>
            {wishlistCount > 0 && (
              <b className="bag-count wishlist-count">{wishlistCount > 99 ? "99+" : wishlistCount}</b>
            )}
          </Link>
          <Link
            className="bag-link app-header-cart"
            href="/cart"
            onClick={handleCartClick}
            aria-label={`Cart, ${itemCount} items`}
            data-cart-bump
          >
            <ShoppingBag size={19} strokeWidth={1.9} />
            <span>Cart</span>
            {itemCount > 0 && <b className="bag-count">{itemCount > 99 ? "99+" : itemCount}</b>}
          </Link>
        </div>
      </div>

      <div className="retail-category-ribbon-wrap">
        <nav className="retail-category-ribbon" aria-label="Quick shop categories">
          <Link href="/shop" className={`ribbon-pill ${pathname === "/shop" ? "is-active" : ""}`}>
            <Grid2X2 size={14} aria-hidden="true" /> Shop All
          </Link>
          <Link
            href="/offers"
            className={`ribbon-pill ribbon-pill-deal ${pathname === "/offers" ? "is-active" : ""}`}
          >
            <Flame size={14} aria-hidden="true" /> Deals & Offers
          </Link>
          <Link
            href="/new-arrivals"
            className={`ribbon-pill ${pathname === "/new-arrivals" ? "is-active" : ""}`}
          >
            <Sparkles size={14} aria-hidden="true" /> New Arrivals
          </Link>
          {categories.slice(0, 9).map((category) => {
            const href = `/categories/${category.slug}`;
            const isActive = pathname === href;
            return (
              <Link key={category.slug} href={href} className={`ribbon-pill ${isActive ? "is-active" : ""}`}>
                {category.name}
              </Link>
            );
          })}
          <Link href="/explore" className={`ribbon-pill ${pathname === "/explore" ? "is-active" : ""}`}>
            All {categories.length || 14} Departments →
          </Link>
        </nav>
      </div>

      <Navigation open={menuOpen} categories={categories} onNavigate={() => setMenuOpen(false)} />
    </header>
  );
}

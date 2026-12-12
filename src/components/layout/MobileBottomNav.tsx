"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Grid2X2, House, ShoppingBag, Store, UserRound } from "lucide-react";
import { useCart } from "@/context/CartContext";

const destinations = [
  { href: "/", label: "Home", icon: House, matches: (path: string) => path === "/" },
  {
    href: "/shop",
    label: "Shop",
    icon: Store,
    matches: (path: string) =>
      path === "/shop" || path === "/search" || path === "/new-arrivals" || path === "/offers",
  },
  {
    href: "/explore",
    label: "Categories",
    icon: Grid2X2,
    matches: (path: string) => path === "/explore" || path.startsWith("/categories/"),
  },
  {
    href: "/cart",
    label: "Cart",
    icon: ShoppingBag,
    matches: (path: string) => path === "/cart" || path === "/wishlist",
  },
  {
    href: "/account",
    label: "Account",
    icon: UserRound,
    matches: (path: string) =>
      path.startsWith("/account") ||
      path.startsWith("/login") ||
      path.startsWith("/signup") ||
      path.startsWith("/forgot-password") ||
      path.startsWith("/reset-password"),
  },
];

export function MobileBottomNav() {
  const pathname = usePathname();
  const { itemCount } = useCart();
  if (pathname.startsWith("/products/")) return null;
  return (
    <nav className="mobile-bottom-nav" aria-label="Primary">
      {destinations.map((destination) => {
        const Icon = destination.icon;
        const active = destination.matches(pathname);
        const cartLabel = destination.label === "Cart" ? `Cart, ${itemCount} items` : destination.label;
        return (
          <Link
            key={destination.href}
            href={destination.href}
            className={`bottom-nav-item ${active ? "is-active" : ""}`}
            aria-label={cartLabel}
            aria-current={active ? "page" : undefined}
            data-cart-bump={destination.label === "Cart" ? "" : undefined}
          >
            <span className="bottom-nav-icon-wrap">
              <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
              {destination.label === "Cart" && itemCount > 0 && (
                <span className="bottom-nav-count" aria-hidden="true">
                  {itemCount > 99 ? "99+" : itemCount}
                </span>
              )}
            </span>
            <span>{destination.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

"use client";

import type { RefObject } from "react";
import { Menu, X } from "lucide-react";

export function MobileMenu({
  open,
  onToggle,
  buttonRef,
}: {
  open: boolean;
  onToggle: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="icon-button mobile-menu-toggle"
      aria-label={open ? "Close shopping menu" : "Open shopping menu"}
      aria-expanded={open}
      aria-controls="navigation-drawer"
      onClick={onToggle}
    >
      {open ? <X size={19} /> : <Menu size={19} />}
      <span className="menu-toggle-label">All</span>
    </button>
  );
}

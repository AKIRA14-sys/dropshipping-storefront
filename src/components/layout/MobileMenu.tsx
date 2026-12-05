"use client";

import type { RefObject } from "react";
import { LayoutGrid, X } from "lucide-react";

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
      className={`icon-button mobile-menu-toggle ${open ? "is-open" : ""}`}
      aria-label={open ? "Close departments menu" : "Open departments menu"}
      aria-expanded={open}
      aria-controls="navigation-drawer"
      onClick={onToggle}
    >
      <span className="menu-toggle-icon" aria-hidden="true">
        {open ? <X size={17} strokeWidth={2.2} /> : <LayoutGrid size={17} strokeWidth={2} />}
      </span>
      <span className="menu-toggle-label">Departments</span>
    </button>
  );
}

"use client";

import { RotateCcw } from "lucide-react";

/** Retry a server-rendered stream without requiring a callback from a Server Component. */
export function RetryButton({ label = "Try again" }: { label?: string }) {
  return (
    <button className="button button-outline" type="button" onClick={() => window.location.reload()}>
      <RotateCcw size={15} aria-hidden="true" /> {label}
    </button>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { NezukoPanel } from "@/components/assistant/NezukoPanel";

interface Props {
  assistantName: string;
  whatsappNumber: string;
  collectBirthday: boolean;
  birthYearRequired: boolean;
  categories: { slug: string; name: string }[];
}

const SEEN_KEY = "storefront.nezuko.visited.v1";

export function NezukoWidget({
  assistantName,
  whatsappNumber,
  collectBirthday,
  birthYearRequired,
  categories,
}: Props) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // Mount on idle so the assistant never delays first paint on a slow phone.
    const start = () => setMounted(true);
    const idle = window.requestIdleCallback?.(start, { timeout: 2500 });
    const timer = window.setTimeout(start, 2000);
    return () => {
      window.clearTimeout(timer);
      if (idle !== undefined && window.cancelIdleCallback) window.cancelIdleCallback(idle);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      // ignore
    }
  }, []);

  if (!mounted) return null;

  return (
    <>
      {open && (
        <NezukoPanel
          assistantName={assistantName}
          whatsappNumber={whatsappNumber}
          collectBirthday={collectBirthday}
          birthYearRequired={birthYearRequired}
          categories={categories}
          onClose={() => setOpen(false)}
        />
      )}
      <button
        type="button"
        className={`nezuko-launcher${open ? " is-open" : ""}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-label={open ? `Close ${assistantName}` : `Chat with ${assistantName}, the NEXTVO assistant`}
        aria-expanded={open}
      >
        <span className="nezuko-launcher-icon" aria-hidden="true">
          {open ? <X size={21} /> : <Sparkles size={21} />}
        </span>
        <span className="nezuko-launcher-copy">
          <strong>{assistantName}</strong>
          <small>Answers in seconds</small>
        </span>
      </button>
    </>
  );
}

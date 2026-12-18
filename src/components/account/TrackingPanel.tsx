"use client";

import { useState } from "react";
import { Copy, ExternalLink, Truck } from "lucide-react";
import { TRACKING_FALLBACK_TEXT, trackingDisplayFor } from "@/lib/preorder-contract";

/**
 * Tracking display (Part 3.2): shows only real stored tracking records,
 * clearly separating the overseas supplier leg from Nigerian last-mile
 * (Speedaf), with the latest verified status and its timestamp. When nothing
 * real exists, the verbatim fallback text is shown and no link is invented.
 */
export function TrackingPanel({ item }: { item: Record<string, unknown> }) {
  const display = trackingDisplayFor(item);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  if (!display.available) {
    return (
      <section className="tracking-panel" aria-label="Tracking">
        <p className="tracking-fallback">{TRACKING_FALLBACK_TEXT}</p>
      </section>
    );
  }

  async function copyNumber(number: string, index: number) {
    try {
      await navigator.clipboard.writeText(number);
      setCopiedIndex(index);
    } catch {
      // Clipboard unavailable - the number stays selectable on screen.
    }
  }

  return (
    <section className="tracking-panel" aria-label="Tracking">
      {display.latestStatus && (
        <p className="tracking-latest">
          <Truck size={15} aria-hidden="true" /> Latest verified status: {display.latestStatus}
        </p>
      )}
      {display.lastUpdate && <p className="tracking-updated">Last update: {display.lastUpdate}</p>}
      {display.records.map((record, index) => (
        <div key={record.kind} className="tracking-record">
          <strong>{record.label}</strong>
          {record.number && (
            <span className="tracking-number">
              {record.number}{" "}
              <button
                type="button"
                aria-label="Copy tracking number"
                onClick={() => void copyNumber(record.number!, index)}
              >
                <Copy size={13} aria-hidden="true" /> {copiedIndex === index ? "Copied" : "Copy"}
              </button>
            </span>
          )}
          {record.url && (
            <a
              href={record.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open tracking"
              className="tracking-link"
            >
              <ExternalLink size={13} aria-hidden="true" /> Open tracking
            </a>
          )}
        </div>
      ))}
    </section>
  );
}

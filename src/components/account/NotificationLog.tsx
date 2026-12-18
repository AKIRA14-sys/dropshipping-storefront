"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";

interface NotificationLogEntry {
  channel: string;
  template: string;
  status: string;
  recipient_masked?: string | null;
  created_at: string;
}

/**
 * Notification log display (Part 3.3): shows the existing Admin-side
 * notification records for this order, read-only. The storefront never sends
 * or schedules notifications - it only displays what the existing system logged.
 */
export function NotificationLog({ orderId }: { orderId: string }) {
  const { client, user } = useAuth();
  const [entries, setEntries] = useState<NotificationLogEntry[]>([]);

  useEffect(() => {
    if (!client || !user?.id || !orderId) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await client
        .from("nextvo_notification_log")
        .select("channel,template,status,recipient_masked,created_at")
        .eq("order_id", orderId)
        .order("created_at", { ascending: false });
      if (cancelled || error || !Array.isArray(data)) return;
      setEntries(data as NotificationLogEntry[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [client, user?.id, orderId]);

  if (entries.length === 0) return null;

  return (
    <section className="notification-log" aria-label="Order notifications">
      <h3>Notifications sent to you</h3>
      <ul>
        {entries.map((entry, index) => (
          <li key={`${entry.created_at}-${index}`}>
            <span className="notification-template">{entry.template}</span>
            <span className="notification-channel">{entry.channel}</span>
            <span className={`notification-status is-${entry.status}`}>{entry.status}</span>
            {entry.recipient_masked && (
              <span className="notification-recipient">{entry.recipient_masked}</span>
            )}
            <span className="notification-when">{entry.created_at}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

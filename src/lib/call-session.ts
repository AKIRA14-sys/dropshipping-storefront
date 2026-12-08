/**
 * Call invitation state, kept in localStorage.
 *
 * The point is to avoid nagging: a customer who declines is not asked again for
 * a while, and nobody is invited twice in the same session.
 */

const DECLINED_KEY = "nextvo.nezuko.call.declined.v1";
const ACCEPTED_KEY = "nextvo.nezuko.call.accepted.v1";

/** How long a decline is respected before the invitation may be offered again. */
export const DECLINE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function read(key: string): number | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(key);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function write(key: string, value: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Storage disabled (private mode / quota). Not worth surfacing to the user.
  }
}

/** True when the invitation should be shown. */
export function shouldOfferCall(now = Date.now()): boolean {
  const declinedAt = read(DECLINED_KEY);
  if (declinedAt && now - declinedAt < DECLINE_COOLDOWN_MS) return false;
  const acceptedAt = read(ACCEPTED_KEY);
  // Do not re-invite during the same browsing period after answering once.
  if (acceptedAt && now - acceptedAt < 24 * 60 * 60 * 1000) return false;
  return true;
}

export function markCallOffered(now = Date.now()): void {
  write(DECLINED_KEY, now);
}

export function markCallAnswered(now = Date.now()): void {
  write(ACCEPTED_KEY, now);
  if (typeof window !== "undefined") window.localStorage.removeItem(DECLINED_KEY);
}

/** Lets the customer undo a decline from a preferences screen. */
export function resetCallInvitation(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(DECLINED_KEY);
  window.localStorage.removeItem(ACCEPTED_KEY);
}

/** Browsers genuinely cannot ring a phone, so callers must say so plainly. */
export const CALL_DISCLOSURE =
  "This voice chat runs inside this page. It cannot ring your phone or reach you when the site is closed.";

/**
 * NEZUKO voice-invitation policy.
 *
 * The point is to invite a customer to the voice session once — warmly, and
 * never twice — then get out of the way. Everything here is deliberately
 * split into two kinds of function:
 *
 *   decideInvitation()   PURE. Reads storage, writes nothing.
 *   markCall*()          WRITES. Only ever called for a real customer action.
 *
 * That split is the whole point. An earlier version wrote a *decline* stamp
 * simply because the invitation had been considered, so a customer whose
 * invitation was suppressed by a cooldown ended up permanently marked as having
 * declined — and a first-time visitor could be locked out before ever seeing the
 * invitation at all. Reading state must never change state.
 */

const DECLINED_KEY = "nextvo.nezuko.call.declined.v2";
const ACCEPTED_KEY = "nextvo.nezuko.call.accepted.v2";
const SHOWN_KEY = "nextvo.nezuko.call.shown.v2";
const DISABLED_KEY = "nextvo.nezuko.call.disabled.v2";

/** Legacy keys from the first implementation; read once, then replaced. */
const LEGACY_DECLINED_KEY = "nextvo.nezuko.call.declined.v1";
const LEGACY_ACCEPTED_KEY = "nextvo.nezuko.call.accepted.v1";

/** How long an explicit decline is respected before the offer may return. */
export const DECLINE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** After the customer answers, do not interrupt with another invitation. */
export const ANSWER_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * After an invitation was actually shown but not acted on (the customer
 * navigated away, ignored it, or the ring timed out), wait before showing it
 * again. Long enough not to nag, short enough that a customer who missed it
 * still gets another chance.
 */
export const SHOWN_COOLDOWN_MS = 12 * 60 * 60 * 1000; // 12 hours

/** How long the ringtone plays before the invitation goes quiet but stays. */
export const RING_DURATION_MS = 25_000;

export type InvitationReason =
  "ok" | "declined" | "answered" | "recently-shown" | "turned-off" | "already-offered-this-visit";

export interface InvitationDecision {
  /** True only when the incoming-call screen should be rendered now. */
  offer: boolean;
  reason: InvitationReason;
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Storage disabled (private mode / blocked cookies).
    return null;
  }
}

function read(key: string): number | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function write(key: string, value: number): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(key, String(value));
  } catch {
    // Quota / private mode. Losing the stamp is better than throwing.
  }
}

function remove(key: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * Per-page-load latch.
 *
 * React re-renders, StrictMode double-effects and several components asking at
 * once must not each produce an invitation. This in-memory flag is claimed
 * exactly once per page load and never persisted, so a genuine page reload can
 * still re-evaluate the stored cooldowns on their own merits.
 */
let offeredThisVisit = false;

/**
 * Decides whether to show the invitation. Pure with respect to storage.
 *
 * A customer who switched automatic invitations off is respected permanently
 * until they switch them back on; a decline is a temporary signal.
 */
export function decideInvitation(now = Date.now()): InvitationDecision {
  if (offeredThisVisit) return { offer: false, reason: "already-offered-this-visit" };

  if (read(DISABLED_KEY)) return { offer: false, reason: "turned-off" };

  const answeredAt = read(ACCEPTED_KEY) ?? read(LEGACY_ACCEPTED_KEY);
  if (answeredAt && now - answeredAt < ANSWER_COOLDOWN_MS) {
    return { offer: false, reason: "answered" };
  }

  const declinedAt = read(DECLINED_KEY) ?? read(LEGACY_DECLINED_KEY);
  if (declinedAt && now - declinedAt < DECLINE_COOLDOWN_MS) {
    return { offer: false, reason: "declined" };
  }

  const shownAt = read(SHOWN_KEY);
  if (shownAt && now - shownAt < SHOWN_COOLDOWN_MS) {
    return { offer: false, reason: "recently-shown" };
  }

  return { offer: true, reason: "ok" };
}

/**
 * Backwards-compatible boolean view of decideInvitation(). Still pure.
 */
export function shouldOfferCall(now = Date.now()): boolean {
  return decideInvitation(now).offer;
}

/** True once something in this page load has already asked. */
export function hasOfferedThisVisit(): boolean {
  return offeredThisVisit;
}

/**
 * Claims the single invitation slot for this page load.
 *
 * Returns false when another mount (or StrictMode's second pass) already
 * claimed it. Call this at the exact moment you commit to rendering the
 * incoming-call screen — not while merely evaluating whether you could.
 */
export function claimInvitationSlot(): boolean {
  if (offeredThisVisit) return false;
  offeredThisVisit = true;
  return true;
}

/**
 * Records that the invitation was actually put on screen.
 *
 * Never call this for a suppressed invitation: a blocked invitation is not a
 * shown one, and must not start the re-show cooldown.
 */
export function markCallInviteShown(now = Date.now()): void {
  write(SHOWN_KEY, now);
}

/** Removes the short "recently shown" stamp without touching a real decline. */
export function clearCallInviteShown(): void {
  remove(SHOWN_KEY);
}

/** The customer pressed Decline (or closed the invitation). Real intent. */
export function markCallDeclined(now = Date.now()): void {
  write(DECLINED_KEY, now);
  remove(LEGACY_DECLINED_KEY);
}

/** The customer pressed Answer. Counts as a positive signal, not a decline. */
export function markCallAnswered(now = Date.now()): void {
  write(ACCEPTED_KEY, now);
  // Answering supersedes an earlier decline — they changed their mind.
  remove(DECLINED_KEY);
  remove(LEGACY_DECLINED_KEY);
}

/**
 * The customer switched automatic invitations off for good.
 *
 * This is separate from declining: a decline says "not this week", this says
 * "never again unless I ask". Only an explicit preference change sets it.
 */
export function disableAutoInvite(now = Date.now()): void {
  write(DISABLED_KEY, now);
  remove(DECLINED_KEY);
  remove(SHOWN_KEY);
}

/** Switches automatic invitations back on. */
export function enableAutoInvite(): void {
  remove(DISABLED_KEY);
  releaseInvitationSlot();
}

/** True when the customer has permanently switched automatic invitations off. */
export function autoInviteDisabled(): boolean {
  return read(DISABLED_KEY) !== null;
}

/** Deprecated alias kept so older call sites cannot write a false decline. */
export const markCallOffered = markCallInviteShown;

/**
 * Clears every invitation stamp, including the in-memory latch.
 *
 * Used by tests and by an explicit "ask me again next time" preference. It is
 * never called automatically, because forgetting a decline would nag customers.
 */
export function resetCallInvitation(): void {
  offeredThisVisit = false;
  remove(DECLINED_KEY);
  remove(ACCEPTED_KEY);
  remove(SHOWN_KEY);
  remove(DISABLED_KEY);
  remove(LEGACY_DECLINED_KEY);
  remove(LEGACY_ACCEPTED_KEY);
}

/** Releases the page-load latch without touching durable state. */
export function releaseInvitationSlot(): void {
  offeredThisVisit = false;
}

/** Browsers genuinely cannot ring a phone, so callers must say so plainly. */
export const CALL_DISCLOSURE =
  "This voice chat runs inside this page. It cannot ring your phone or reach you when the site is closed.";

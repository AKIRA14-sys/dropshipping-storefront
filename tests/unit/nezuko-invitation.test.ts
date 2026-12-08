import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANSWER_COOLDOWN_MS,
  DECLINE_COOLDOWN_MS,
  RING_DURATION_MS,
  SHOWN_COOLDOWN_MS,
  claimInvitationSlot,
  decideInvitation,
  hasOfferedThisVisit,
  markCallAnswered,
  markCallDeclined,
  markCallInviteShown,
  releaseInvitationSlot,
  resetCallInvitation,
  shouldOfferCall,
} from "@/lib/call-session";

/**
 * These tests exist because the first implementation wrote a *decline* stamp
 * whenever the invitation was merely considered. The result was that a customer
 * whose invitation was suppressed by a cooldown stayed marked as having declined,
 * and a first-time visitor could be locked out before seeing anything.
 *
 * Rule under test: reading invitation state must never mutate it.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeEach(() => {
  resetCallInvitation();
  window.localStorage.clear();
});

afterEach(() => {
  resetCallInvitation();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("first-time customer", () => {
  it("is invited after onboarding", () => {
    expect(decideInvitation()).toEqual({ offer: true, reason: "ok" });
  });

  it("is still invited when the onboarding name was the only thing saved", () => {
    // Nothing in storage yet — the host has just received the ONBOARDED_EVENT.
    expect(shouldOfferCall()).toBe(true);
  });
});

describe("reading state is read-only", () => {
  it("does not modify storage when deciding", () => {
    decideInvitation();
    decideInvitation();
    decideInvitation();
    expect(window.localStorage.length).toBe(0);
  });

  it("does not record a decline merely because an invitation was blocked", () => {
    const now = Date.now();
    markCallDeclined(now);

    // Blocked invitations, checked twice.
    expect(shouldOfferCall(now + HOUR)).toBe(false);
    expect(shouldOfferCall(now + 2 * HOUR)).toBe(false);

    // The original decline stamp is untouched: no new decline was invented, and
    // the cooldown still expires when it should.
    expect(shouldOfferCall(now + DECLINE_COOLDOWN_MS + HOUR)).toBe(true);
  });

  it("does not start the shown-cooldown for a suppressed invitation", () => {
    const now = Date.now();
    markCallAnswered(now);
    const decision = decideInvitation(now + 1000);
    expect(decision.offer).toBe(false);
    expect(decision.reason).toBe("answered");

    // Answer cooldown expires; nothing else was recorded in the meantime.
    expect(shouldOfferCall(now + ANSWER_COOLDOWN_MS + 1000)).toBe(true);
  });
});

describe("decline cooldown", () => {
  it("creates a seven-day cooldown on a real decline", () => {
    const now = Date.now();
    markCallDeclined(now);
    expect(DECLINE_COOLDOWN_MS).toBe(7 * DAY);
    expect(decideInvitation(now + HOUR)).toEqual({ offer: false, reason: "declined" });
    expect(shouldOfferCall(now + DECLINE_COOLDOWN_MS - HOUR)).toBe(false);
  });

  it("offers again once seven days have passed", () => {
    const now = Date.now();
    markCallDeclined(now);
    expect(shouldOfferCall(now + DECLINE_COOLDOWN_MS + 1000)).toBe(true);
  });
});

describe("answer cooldown", () => {
  it("creates a 24-hour cooldown on answering", () => {
    const now = Date.now();
    markCallAnswered(now);
    expect(ANSWER_COOLDOWN_MS).toBe(DAY);
    expect(decideInvitation(now + HOUR)).toEqual({ offer: false, reason: "answered" });
    expect(shouldOfferCall(now + ANSWER_COOLDOWN_MS + 1000)).toBe(true);
  });

  it("clears an earlier decline, because answering is a change of mind", () => {
    const now = Date.now();
    markCallDeclined(now);
    markCallAnswered(now + 1000);
    // Blocked by "answered", not by the old decline.
    expect(decideInvitation(now + 2000).reason).toBe("answered");
    // One day later the old decline must not resurface.
    expect(shouldOfferCall(now + 1000 + ANSWER_COOLDOWN_MS + 1000)).toBe(true);
  });
});

describe("shown cooldown", () => {
  it("does not re-show an invitation that was displayed but ignored", () => {
    const now = Date.now();
    markCallInviteShown(now);
    expect(SHOWN_COOLDOWN_MS).toBe(12 * HOUR);
    expect(decideInvitation(now + HOUR)).toEqual({ offer: false, reason: "recently-shown" });
    expect(shouldOfferCall(now + SHOWN_COOLDOWN_MS + 1000)).toBe(true);
  });

  it("keeps the ring bounded so an ignored invitation stops ringing", () => {
    expect(RING_DURATION_MS).toBeLessThanOrEqual(30_000);
  });
});

describe("duplicate suppression", () => {
  it("claims the invitation slot exactly once per page load", () => {
    expect(hasOfferedThisVisit()).toBe(false);
    expect(claimInvitationSlot()).toBe(true);
    expect(claimInvitationSlot()).toBe(false);
    expect(hasOfferedThisVisit()).toBe(true);
  });

  it("treats a second mount in the same page load as already offered", () => {
    // Simulates StrictMode double-invoking an effect.
    claimInvitationSlot();
    expect(decideInvitation()).toEqual({ offer: false, reason: "already-offered-this-visit" });
  });

  it("re-evaluates stored cooldowns after a real page reload", () => {
    // A fresh page load releases the in-memory latch but keeps durable stamps.
    const now = Date.now();
    markCallDeclined(now);
    releaseInvitationSlot();
    expect(decideInvitation(now + HOUR).reason).toBe("declined");
    // Nothing was claimed by merely looking.
    expect(hasOfferedThisVisit()).toBe(false);
  });
});

describe("reset", () => {
  it("clears every stamp so the customer can be asked again", () => {
    markCallDeclined(Date.now());
    markCallInviteShown(Date.now());
    markCallAnswered(Date.now());
    resetCallInvitation();
    expect(window.localStorage.length).toBe(0);
    expect(shouldOfferCall()).toBe(true);
  });

  it("releases the page-load latch", () => {
    claimInvitationSlot();
    resetCallInvitation();
    expect(hasOfferedThisVisit()).toBe(false);
    expect(claimInvitationSlot()).toBe(true);
  });
});

describe("legacy storage keys", () => {
  it("honours a decline written by the previous version", () => {
    const now = Date.now();
    window.localStorage.setItem("nextvo.nezuko.call.declined.v1", String(now));
    expect(decideInvitation(now + HOUR).reason).toBe("declined");
  });

  it("honours an acceptance written by the previous version", () => {
    const now = Date.now();
    window.localStorage.setItem("nextvo.nezuko.call.accepted.v1", String(now));
    expect(decideInvitation(now + HOUR).reason).toBe("answered");
  });
});

describe("storage unavailable", () => {
  it("never throws and falls back to offering", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => decideInvitation()).not.toThrow();
    expect(shouldOfferCall()).toBe(true);
    spy.mockRestore();
  });
});

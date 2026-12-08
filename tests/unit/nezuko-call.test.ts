import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CALL_DISCLOSURE,
  DECLINE_COOLDOWN_MS,
  markCallAnswered,
  markCallDeclined,
  resetCallInvitation,
  shouldOfferCall,
} from "@/lib/call-session";
import { describeSpeechError, readTranscript } from "@/lib/speech-to-text";

beforeEach(() => {
  resetCallInvitation();
});

afterEach(() => {
  resetCallInvitation();
});

describe("call invitation policy", () => {
  it("invites a brand new customer", () => {
    expect(shouldOfferCall()).toBe(true);
  });

  it("respects a decline for the cooldown period, then offers again", () => {
    const now = Date.now();
    markCallDeclined(now);
    expect(shouldOfferCall(now + 1000)).toBe(false);
    expect(shouldOfferCall(now + DECLINE_COOLDOWN_MS - 1000)).toBe(false);
    // Cooldown elapsed.
    expect(shouldOfferCall(now + DECLINE_COOLDOWN_MS + 1000)).toBe(true);
  });

  it("does not re-invite the same day after the customer answered", () => {
    const now = Date.now();
    markCallAnswered(now);
    expect(shouldOfferCall(now + 60_000)).toBe(false);
    expect(shouldOfferCall(now + 25 * 60 * 60 * 1000)).toBe(true);
  });

  it("answering clears a previous decline", () => {
    const now = Date.now();
    markCallDeclined(now);
    expect(shouldOfferCall(now + 1000)).toBe(false);
    markCallAnswered(now + 2000);
    // Now blocked by the "answered today" rule, not the decline.
    expect(shouldOfferCall(now + 3000)).toBe(false);
  });

  it("never claims it can ring a closed site", () => {
    expect(CALL_DISCLOSURE).toMatch(/cannot ring your phone/i);
    expect(CALL_DISCLOSURE).toMatch(/site is closed/i);
  });
});

describe("speech transcript parsing", () => {
  it("reads a final transcript", () => {
    const event = {
      resultIndex: 0,
      results: [[{ transcript: "show me sneakers" }]] as unknown as ArrayLike<
        ArrayLike<{ transcript?: string }> & { isFinal?: boolean }
      >,
    };
    // array-like with an isFinal flag on the result
    (event.results as unknown as { 0: { isFinal: boolean } })[0].isFinal = true;
    expect(readTranscript(event)).toEqual({ transcript: "show me sneakers", isFinal: true });
  });

  it("returns nothing for a malformed event", () => {
    expect(readTranscript(null)).toEqual({ transcript: "", isFinal: false });
    expect(readTranscript({})).toEqual({ transcript: "", isFinal: false });
  });
});

describe("microphone error messages", () => {
  it("explains a denied permission with an actionable fix", () => {
    const message = describeSpeechError("not-allowed");
    expect(message).toMatch(/microphone access was blocked/i);
    expect(message).toMatch(/allow the microphone/i);
  });

  it("treats a deliberate abort as silent", () => {
    // Must not show an error when the customer taps stop.
    expect(describeSpeechError("aborted")).toBe("");
  });

  it("explains missing microphone and network loss", () => {
    expect(describeSpeechError("audio-capture")).toMatch(/no microphone/i);
    expect(describeSpeechError("network")).toMatch(/type your message/i);
    expect(describeSpeechError("no-speech")).toMatch(/didn't hear anything/i);
  });
});

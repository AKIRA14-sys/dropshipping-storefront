"use client";

/**
 * NEZUKO invitation host.
 *
 * Why this component exists
 * -------------------------
 * The automatic welcome invitation used to live inside `NezukoPanel`, which is
 * only mounted while the chat widget is open. A customer who finished onboarding
 * and then closed the widget never saw the incoming-call screen at all — the
 * effect that was supposed to offer it never ran.
 *
 * This host is mounted by the root layout, so it is alive on every page whether
 * or not the widget is open. It is the ONLY place that decides to show an
 * automatic invitation, which is what makes duplicates impossible to produce by
 * accident.
 *
 * Rules encoded here:
 *   1. Nothing is offered before the profile is saved (onboarded === true).
 *   2. A missing display name is NOT a reason to stay silent. The first version
 *      required a name to proceed, so a shopper who accepted a blanked name —
 *      or who finished onboarding on a page where the panel had already
 *      unmounted — got no invitation at all. The name only changes the greeting.
 *   3. The decision (pure) and the claim (write) are separate calls, so a
 *      suppressed invitation can never be recorded as shown or declined.
 *   4. One claim per page load, whatever React does with re-renders or StrictMode.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { NezukoCall } from "@/components/assistant/NezukoCall";
import {
  claimInvitationSlot,
  decideInvitation,
  markCallInviteShown,
  releaseInvitationSlot,
} from "@/lib/call-session";
import { readAssistantDeviceToken } from "@/lib/nezuko-client";
import { createVoiceSessionId, trackVoiceSessionEvent } from "@/lib/voice-session-client";
import type { AiChatTurn, AiProfile } from "@/types/ai-assistant";

/** Fired by NezukoPanel the moment a profile save succeeds. */
export const ONBOARDED_EVENT = "nextvo:nezuko-onboarded";
/** Fired when the customer taps the phone button in the panel. */
export const MANUAL_CALL_EVENT = "nextvo:nezuko-call-requested";
/** Fired for each voice turn so an open chat thread can mirror it. */
export const VOICE_TURN_EVENT = "nextvo:nezuko-voice-turn";

export interface OnboardedEventDetail {
  displayName: string;
}

/** Give the chat a beat to show its welcome bubble before the call overlay. */
const INVITE_DELAY_MS = 700;

interface Props {
  assistantName: string;
  whatsappNumber: string;
}

export function NezukoInvitationHost({ assistantName, whatsappNumber }: Props) {
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [callOpen, setCallOpen] = useState(false);
  const [callReason, setCallReason] = useState<"invite" | "manual">("invite");

  // One claim per page load, shared by every re-render and every mount.
  const claimedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  // The analytics id of the session currently offered/opened. Created here —
  // not inside NezukoCall — so StrictMode remounts share one session.
  const sessionIdRef = useRef<string>("");

  const deviceToken = useCallback(() => readAssistantDeviceToken(), []);

  const post = useCallback(
    async (payload: Record<string, unknown>) => {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, deviceToken: deviceToken() }),
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return { ok: response.ok, json };
    },
    [deviceToken],
  );

  /**
   * Commits to showing the invitation — or does nothing at all.
   *
   * `claimInvitationSlot()` is the only write on the "decided to offer" path;
   * `markCallInviteShown()` runs only once the screen is genuinely rendered.
   * A name is optional: without one, NEZUKO greets the customer neutrally.
   */
  const offerInvitation = useCallback((name: string | null) => {
    if (name) setDisplayName(name);
    const decision = decideInvitation();
    if (!decision.offer) return;
    if (!claimedRef.current && !claimInvitationSlot()) return;
    claimedRef.current = true;
    markCallInviteShown();
    sessionIdRef.current = createVoiceSessionId();
    trackVoiceSessionEvent({ sessionId: sessionIdRef.current, event: "offered" });
    setCallReason("invite");
    setCallOpen(true);
  }, []);

  /** An onboarded customer returning later still gets a welcome offer. */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { ok, json } = await post({ action: "bootstrap" });
      if (cancelled || !ok || !json) return;
      const profile = json.profile as AiProfile | null;
      if (!profile?.onboarded) return;
      if (timerRef.current !== null) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        offerInvitation(profile.displayName?.trim() || null);
      }, INVITE_DELAY_MS);
    })();
    return () => {
      cancelled = true;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [offerInvitation, post]);

  /**
   * The onboarding just saved. This is the primary path: the panel tells us the
   * save succeeded and hands over the name it saved, so there is no extra round
   * trip and no chance of greeting someone before their name exists.
   */
  useEffect(() => {
    const onOnboarded = (event: Event) => {
      const detail = (event as CustomEvent<OnboardedEventDetail>).detail;
      const name = String(detail?.displayName ?? "").trim();
      // Deliberately NOT gated on `name`: an empty or rejected name must still
      // produce an invitation, because the storefront cannot know on this side
      // whether the customer typed one.
      window.setTimeout(() => offerInvitation(name || null), INVITE_DELAY_MS);
    };

    const onManual = (event: Event) => {
      const detail = (event as CustomEvent<{ displayName?: string }>).detail;
      const name = String(detail?.displayName ?? "").trim();
      if (name) setDisplayName(name);
      // A manual call was never offered: the session row is created when the
      // customer's answer arrives.
      sessionIdRef.current = createVoiceSessionId();
      setCallReason("manual");
      setCallOpen(true);
    };

    window.addEventListener(ONBOARDED_EVENT, onOnboarded);
    window.addEventListener(MANUAL_CALL_EVENT, onManual);
    return () => {
      window.removeEventListener(ONBOARDED_EVENT, onOnboarded);
      window.removeEventListener(MANUAL_CALL_EVENT, onManual);
    };
  }, [offerInvitation]);

  /**
   * Ask NEZUKO one question and return her reply.
   *
   * Uses the same `/api/assistant` chat action the text UI uses — there is no
   * second AI path, so voice and text can never disagree.
   */
  const askNezuko = useCallback(
    async (message: string): Promise<string | null> => {
      const clean = message.trim().slice(0, 600);
      if (!clean) return null;
      const { ok, json } = await post({
        action: "chat",
        message: clean,
        history: [] as AiChatTurn[],
        page: typeof window === "undefined" ? "/" : window.location.pathname,
      });
      if (!ok || !json) return null;
      const reply = String(json.reply ?? "").trim();
      if (!reply) return null;
      if (typeof window !== "undefined") {
        // Mirror the exchange into the chat thread if it happens to be open.
        window.dispatchEvent(
          new CustomEvent<{ role: "user" | "assistant"; content: string }>(VOICE_TURN_EVENT, {
            detail: { role: "user", content: clean },
          }),
        );
        window.dispatchEvent(
          new CustomEvent<{ role: "user" | "assistant"; content: string }>(VOICE_TURN_EVENT, {
            detail: { role: "assistant", content: reply },
          }),
        );
      }
      return reply;
    },
    [post],
  );

  const close = useCallback(() => {
    setCallOpen(false);
  }, []);

  if (!callOpen) return null;

  return (
    <NezukoCall
      assistantName={assistantName}
      whatsappNumber={whatsappNumber}
      displayName={displayName}
      autoInvite={callReason === "invite"}
      onAsk={askNezuko}
      onClose={close}
      sessionId={sessionIdRef.current}
    />
  );
}

/** Test seam: drop the page-load latch without touching stored cooldowns. */
export function resetInvitationHostForTests(): void {
  releaseInvitationSlot();
}

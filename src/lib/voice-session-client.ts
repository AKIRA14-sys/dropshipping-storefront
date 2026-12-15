import { readAssistantDeviceToken } from "@/lib/nezuko-client";
import type { VoiceSessionEvent } from "@/lib/assistant-analytics";

/**
 * Fire-and-forget client for voice-session lifecycle events.
 *
 * Every call is best-effort: the voice UI must keep working when the network,
 * the analytics table (migration 013) or the whole API is unavailable. The raw
 * device token travels to our own API over TLS and is hashed server-side before
 * storage — analytics never receive it in raw form.
 */

export interface VoiceSessionTrackInput {
  sessionId: string;
  event: VoiceSessionEvent;
  agent?: "nezuko" | "zenitsu";
  failureReason?: string;
  speechToTextProvider?: string;
  ttsProvider?: string;
  ttsModel?: string;
}

export function createVoiceSessionId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function trackVoiceSessionEvent(input: VoiceSessionTrackInput): void {
  if (typeof window === "undefined") return;
  try {
    const body = JSON.stringify({
      deviceToken: readAssistantDeviceToken(),
      sessionId: input.sessionId,
      event: input.event,
      agent: input.agent ?? "nezuko",
      failureReason: input.failureReason ?? "",
      speechToTextProvider: input.speechToTextProvider ?? "browser",
      ttsProvider: input.ttsProvider ?? "fish-audio",
      ttsModel: input.ttsModel ?? "",
    });
    void fetch("/api/assistant/voice-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }).catch(() => {
      // Analytics must never disturb the call.
    });
  } catch {
    // Storage disabled or fetch unavailable — tracking is best-effort.
  }
}

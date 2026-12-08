/**
 * Speech-to-text adapter.
 *
 * The provider has not been chosen yet, so this file defines the contract and a
 * working default rather than locking in a vendor.
 *
 * DEFAULT: the browser's own Web Speech API. It is free, needs no key, sends no
 * audio to our servers, and works on Chrome on Android and Safari on iOS. Its
 * limits are real: quality varies by device, it is not available on Firefox, and
 * Safari requires a user gesture per session. That is acceptable for a shopping
 * assistant and avoids introducing a paid dependency.
 *
 * SWAPPING IN A SERVER-SIDE PROVIDER
 * ----------------------------------
 * Implement `ServerSttProvider` below and set `STT_PROVIDER=server`. The call UI
 * already routes through `transcribeAudio`, so only that function's server path
 * needs a vendor added. Candidate vendors and their current terms are compared
 * in docs/ai-gateway-contract.md — none is enabled here because choosing one
 * requires the owner's decision on cost, language support and privacy.
 */

export type SpeechRecognitionMode = "browser" | "server" | "unavailable";

export interface TranscribeResult {
  ok: boolean;
  text: string;
  reason: string;
}

/** Which mode this deployment can use. */
export function speechRecognitionMode(): SpeechRecognitionMode {
  if (process.env.STT_PROVIDER === "server" && process.env.STT_API_KEY) return "server";
  return "browser";
}

export interface BrowserRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

interface SpeechWindow {
  SpeechRecognition?: new () => BrowserRecognitionLike;
  webkitSpeechRecognition?: new () => BrowserRecognitionLike;
}

/** Returns a fresh recogniser, or null when the browser cannot do it. */
export function createBrowserRecogniser(language = "en-NG"): BrowserRecognitionLike | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as SpeechWindow;
  const Ctor = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  if (!Ctor) return null;
  try {
    const recogniser = new Ctor();
    recogniser.lang = language;
    recogniser.continuous = false;
    recogniser.interimResults = true;
    recogniser.maxAlternatives = 1;
    return recogniser;
  } catch {
    return null;
  }
}

/** Pull the transcript out of a Web Speech API result event. */
export function readTranscript(event: unknown): { transcript: string; isFinal: boolean } {
  const raw = event as {
    resultIndex?: number;
    results?: ArrayLike<ArrayLike<{ transcript?: string }> & { isFinal?: boolean }>;
  };
  if (!raw?.results) return { transcript: "", isFinal: false };

  let transcript = "";
  let isFinal = false;
  for (let index = raw.resultIndex ?? 0; index < raw.results.length; index += 1) {
    const result = raw.results[index];
    const alternative = result?.[0];
    if (alternative?.transcript) transcript += alternative.transcript;
    if (result?.isFinal) isFinal = true;
  }
  return { transcript: transcript.trim(), isFinal };
}

/** Map a Web Speech error code to something a shopper can act on. */
export function describeSpeechError(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone access was blocked. Tap the padlock in your browser bar, allow the microphone, then try again.";
    case "no-speech":
      return "I didn't hear anything. Tap the microphone and speak again.";
    case "audio-capture":
      return "No microphone was found on this device.";
    case "network":
      return "Speech recognition needs a connection, and it dropped. You can type your message instead.";
    case "aborted":
      return "";
    default:
      return "Voice input stopped. You can tap the microphone again or type your message.";
  }
}

/**
 * Server-side STT seam. Deliberately unimplemented: adding a vendor here without
 * the owner's approval would both invent a dependency and risk a charge.
 */
export async function transcribeAudio(_audio: ArrayBuffer, _mimeType: string): Promise<TranscribeResult> {
  if (speechRecognitionMode() !== "server") {
    return {
      ok: false,
      text: "",
      reason: "Server-side speech recognition is not configured. Using browser recognition instead.",
    };
  }
  return {
    ok: false,
    text: "",
    reason: "No server-side speech-to-text vendor has been selected yet.",
  };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff, Loader2, Volume2, X } from "lucide-react";
import {
  createBrowserRecogniser,
  describeSpeechError,
  readTranscript,
  type BrowserRecognitionLike,
} from "@/lib/speech-to-text";
import { CALL_DISCLOSURE, markCallAnswered, markCallDeclined } from "@/lib/call-session";
import { createVoiceSessionId, trackVoiceSessionEvent } from "@/lib/voice-session-client";
import type { VoiceSessionEvent } from "@/lib/assistant-analytics";
import { formatWhatsAppHref } from "@/lib/store-settings";

/**
 * NEZUKO website voice session.
 *
 * This is an in-page voice conversation, not a telephone call. It only exists
 * while the customer has the site open — a website cannot ring a phone, wake a
 * closed tab, or reach someone after they leave. The UI says so plainly, and
 * never pretends to be a real incoming call while looking like one.
 *
 * Flow: invitation -> Answer (a real tap) -> microphone permission -> greeting
 * -> speech recognition -> the existing chat API -> Fish Audio reply -> loop.
 *
 * WHY THE MICROPHONE IS ONLY REQUESTED FROM A TAP
 * -----------------------------------------------
 * `getUserMedia()` needs a user gesture. An earlier version requested it from an
 * effect, and when the customer opened the session via the phone button it was
 * called without a gesture at all — so the browser blocked it, and the customer
 * ended up with an unexplained "microphone blocked" message. Every request for
 * the microphone now happens inside a click handler, and there is exactly one
 * of them per session.
 *
 * WHY THE VOICE IS PRELOADED ON THE INVITATION SCREEN
 * ---------------------------------------------------
 * Speaking the greeting straight after Answer meant a race: the server round
 * trip for Fish Audio had not finished, so the greeting fell back to the
 * device's built-in voice — which is not the voice the owner chose. The chosen
 * voice is now warmed while the phone is still ringing, so the first thing the
 * customer hears is already correct.
 */

export type CallPhase = "ringing" | "connecting" | "live" | "ended";

export interface NezukoCallProps {
  /** Store setting, normally "NEZUKO". */
  assistantName?: string;
  /** Customer's saved display name — the greeting uses the first word. */
  displayName?: string | null;
  /**
   * True when this is an automatic invitation. The screen then starts on the
   * incoming-call phase; otherwise the customer already chose to call.
   */
  autoInvite?: boolean;
  /** WhatsApp digits for the "continue by text" escape hatch. */
  whatsappNumber?: string;
  /** Sends a message to NEZUKO and returns her reply text. */
  onAsk: (message: string) => Promise<string | null>;
  onClose?: () => void;
  /**
   * Voice-session analytics id. The invitation host creates one per session and
   * passes it in, so React StrictMode remounts cannot fork a session in two.
   * Tracking is best-effort and never affects the call itself.
   */
  sessionId?: string;
}

export const GREETING = (name: string, storeName = "NEXTVO Store") =>
  `Hello ${name}! Welcome to ${storeName}. I'm NEZUKO, your personal shopping assistant. How can I help you today?`;

/** First word of the saved name, or a neutral fallback. */
export function firstNameOf(displayName?: string | null): string {
  return (displayName ?? "").trim().split(/\s+/)[0] || "there";
}

/** A short two-tone ring, synthesised so no audio asset is required. */
export function playRingtone(): (() => void) | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    const context = new Ctor();
    // Autoplay policy: if this is blocked the promise never resolves into a
    // running context, and we silently fall back to the silent invitation.
    void context.resume?.();
    const now = context.currentTime;
    for (let ring = 0; ring < 2; ring += 1) {
      const start = now + ring * 0.9;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
      gain.connect(context.destination);
      for (const [offset, frequency] of [
        [0, 440],
        [0.22, 554],
      ] as const) {
        const oscillator = context.createOscillator();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        oscillator.connect(gain);
        oscillator.start(start + offset);
        oscillator.stop(start + offset + 0.2);
      }
    }
    return () => {
      void context.close().catch(() => {});
    };
  } catch {
    return null;
  }
}

interface TtsProbe {
  available: boolean;
  reason: string;
  model: string;
}

export function NezukoCall({
  assistantName = "NEZUKO",
  displayName,
  autoInvite = false,
  whatsappNumber = "",
  onAsk,
  onClose,
  sessionId,
}: NezukoCallProps) {
  const name = firstNameOf(displayName);

  const [phase, setPhase] = useState<CallPhase>(autoInvite ? "ringing" : "connecting");
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [micReady, setMicReady] = useState(false);
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [lastReply, setLastReply] = useState("");
  const [voiceReplies, setVoiceReplies] = useState(true);
  const [typed, setTyped] = useState("");
  const [tts, setTts] = useState<TtsProbe>({ available: false, reason: "", model: "" });

  const recogniserRef = useRef<BrowserRecognitionLike | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopRingRef = useRef<(() => void) | null>(null);
  const endedRef = useRef(false);
  const greetedRef = useRef(false);
  /** Pre-fetched greeting audio, so the chosen voice plays immediately. */
  const preloadedRef = useRef<{ text: string; blob: Blob } | null>(null);
  const screenReaderRef = useRef<HTMLDivElement | null>(null);

  // --- voice-session analytics (best-effort; never affects the call) --------
  const sessionRef = useRef<string>(sessionId ?? "");
  if (!sessionRef.current) sessionRef.current = createVoiceSessionId();
  const terminalEventRef = useRef(false);
  const phaseRef = useRef<CallPhase>(phase);
  phaseRef.current = phase;

  const trackSessionEvent = useCallback(
    (event: VoiceSessionEvent, failureReason = "") => {
      const terminal = event === "declined" || event === "ignored" || event === "ended" || event === "failed";
      if (terminal) {
        if (terminalEventRef.current) return;
        terminalEventRef.current = true;
      }
      trackVoiceSessionEvent({
        sessionId: sessionRef.current,
        event,
        failureReason,
        ttsModel: tts.model,
      });
    },
    [tts.model],
  );

  /** Closing the invitation without answering is an ignore, never a decline. */
  const dismiss = useCallback(() => {
    if (phaseRef.current === "ringing") trackSessionEvent("ignored");
    else if (phaseRef.current === "live") trackSessionEvent("ended");
    onClose?.();
  }, [onClose, trackSessionEvent]);

  // Ask the server once whether Fish Audio is usable. A failure here must never
  // block the invitation, so the error is swallowed on purpose.
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/assistant/tts", { method: "GET" })
      .then((response) => response.json())
      .then((data: { available?: boolean; problem?: string; model?: string }) => {
        if (cancelled) return;
        setTts({
          available: data.available === true,
          reason: data.available === true ? "" : (data.problem ?? ""),
          model: typeof data.model === "string" ? data.model : "",
        });
      })
      .catch(() => {
        if (!cancelled) setTts({ available: false, reason: "", model: "" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      try {
        URL.revokeObjectURL(audioRef.current.src);
      } catch {
        /* nothing to revoke */
      }
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  /** Device voice: free, offline, always there as the last resort. */
  const speakWithDevice = useCallback((text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1;
      utterance.pitch = 1.1;
      utterance.lang = "en-NG";
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }, []);

  /** Fetches Fish Audio audio for one line, or null when it is unusable. */
  const fetchSpeech = useCallback(async (text: string): Promise<Blob | null> => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25_000);
      const response = await fetch("/api/assistant/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      if (response.ok) {
        const blob = await response.blob();
        return blob.size > 0 ? blob : null;
      }
      // Non-retryable: stop trying Fish Audio for this session rather than
      // making the customer wait on a doomed request for every reply.
      if (response.status === 402 || response.status === 502 || response.status === 501) {
        setTts((current) => ({ available: false, reason: "", model: current.model }));
      }
    } catch {
      // Network/timeout — caller falls through to the device voice.
    }
    return null;
  }, []);

  const speak = useCallback(
    async (text: string) => {
      if (!voiceReplies || !text.trim()) return;
      stopSpeaking();

      const line = text.length > 1200 ? text.slice(0, 1200) : text;

      if (tts.available) {
        // Use the preloaded clip when it matches, so the chosen voice starts
        // instantly instead of after a round trip.
        const preloaded = preloadedRef.current;
        const blob = preloaded && preloaded.text === line ? preloaded.blob : await fetchSpeech(line);
        if (preloaded && preloaded.text === line) preloadedRef.current = null;

        if (blob) {
          try {
            const audio = new Audio(URL.createObjectURL(blob));
            audioRef.current = audio;
            await audio.play();
            return;
          } catch {
            // Autoplay refused — fall through to the device voice.
          }
        }
      }

      if (!speakWithDevice(line)) {
        setWarning("Voice output is not available on this device. The text reply is above.");
      }
    },
    [fetchSpeech, speakWithDevice, stopSpeaking, tts.available, voiceReplies],
  );

  /**
   * Warms the chosen voice while the phone is still ringing.
   *
   * This is what fixes "she used a voice I didn't pick": the greeting used to be
   * synthesised after Answer, and if that request had not landed yet the fallback
   * device voice spoke instead.
   */
  const preloadGreeting = useCallback(async () => {
    const greeting = GREETING(name);
    const blob = await fetchSpeech(greeting);
    // Only keep it if it is the chosen voice; a null means the device voice
    // will speak instead, which is the documented fallback.
    if (blob) preloadedRef.current = { text: greeting, blob };
  }, [fetchSpeech, name]);

  useEffect(() => {
    // Deliberately not gated on `tts.available`: the probe and this request race
    // each other, and waiting for the probe is what let the device voice speak
    // the first line. A failed attempt costs one cheap request and returns null.
    void preloadGreeting();
  }, [preloadGreeting]);

  const stopListening = useCallback(() => {
    const recogniser = recogniserRef.current;
    recogniserRef.current = null;
    setListening(false);
    if (recogniser) {
      try {
        recogniser.abort();
      } catch {
        /* already stopped */
      }
    }
  }, []);

  const sendToNezuko = useCallback(
    async (message: string) => {
      if (endedRef.current) return;
      setThinking(true);
      setStatus("NEZUKO is thinking…");
      try {
        const reply = await onAsk(message);
        if (endedRef.current) return;
        if (!reply) {
          setStatus("I couldn't reach the assistant. You can type your question instead.");
          return;
        }
        setLastReply(reply);
        setStatus("");
        await speak(reply);
        if (!endedRef.current) setStatus("Tap the microphone to speak again.");
      } catch {
        setStatus("Something went wrong. You can type your question instead.");
      } finally {
        setThinking(false);
      }
    },
    [onAsk, speak],
  );

  const startListening = useCallback(async () => {
    if (muted || thinking || endedRef.current) return;

    // Ask for the microphone only here, inside the tap. Requesting it from an
    // effect is what made the browser block it.
    if (!micReady) {
      try {
        if (navigator.mediaDevices?.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach((track) => track.stop());
        }
        setMicReady(true);
      } catch (issue) {
        const issueName = issue instanceof Error ? issue.name : "";
        trackSessionEvent("failed", issueName === "NotAllowedError" ? "microphone-blocked" : "no-microphone");
        setError(
          issueName === "NotAllowedError"
            ? "Microphone access was blocked. Tap the padlock in your browser bar, allow the microphone, then tap Speak again. You can type your question meanwhile."
            : "No microphone was found on this device. You can type your question instead.",
        );
        return;
      }
    }

    stopSpeaking();

    const recogniser = createBrowserRecogniser();
    if (!recogniser) {
      trackSessionEvent("failed", "speech-unsupported");
      setStatus("Voice input isn't supported in this browser. You can type your question instead.");
      return;
    }

    recogniserRef.current = recogniser;
    recogniser.onstart = () => {
      setListening(true);
      setError("");
      setStatus("Listening…");
    };
    recogniser.onresult = (event) => {
      const { transcript: spoken, isFinal } = readTranscript(event);
      if (spoken) setTranscript(spoken);
      if (isFinal && spoken) {
        setTranscript("");
        stopListening();
        void sendToNezuko(spoken);
      }
    };
    recogniser.onerror = (event) => {
      const code = (event as { error?: string })?.error ?? "";
      const message = describeSpeechError(code);
      setListening(false);
      recogniserRef.current = null;
      if (message) {
        setError(message);
        setStatus("");
      }
    };
    recogniser.onend = () => {
      setListening(false);
      recogniserRef.current = null;
    };

    try {
      recogniser.start();
    } catch {
      setError("Could not start the microphone. Tap the microphone button to try again.");
    }
  }, [micReady, muted, sendToNezuko, stopListening, stopSpeaking, thinking, trackSessionEvent]);

  /**
   * Answer — always reached from a real tap (the Answer button, or the phone
   * button in the chat panel). The microphone is NOT requested here: it is
   * requested when the customer first taps Speak, which is both a genuine
   * gesture and a clearer moment to explain the prompt.
   */
  const answer = useCallback(async () => {
    setPhase("live");
    setError("");
    setWarning("");
    setStatus("Connecting…");
    stopRingRef.current?.();
    stopRingRef.current = null;
    endedRef.current = false;
    markCallAnswered();
    trackSessionEvent("answered");

    const greeting = GREETING(name);
    setLastReply(greeting);
    await speak(greeting);
    if (!endedRef.current) setStatus("Tap Speak and talk to me.");
  }, [name, speak, trackSessionEvent]);

  const decline = useCallback(() => {
    // A real decline: respect it for a full week.
    markCallDeclined();
    trackSessionEvent("declined");
    stopRingRef.current?.();
    stopRingRef.current = null;
    endedRef.current = true;
    stopSpeaking();
    setPhase("ended");
    setStatus("");
  }, [stopSpeaking, trackSessionEvent]);

  const endCall = useCallback(() => {
    endedRef.current = true;
    trackSessionEvent("ended");
    stopListening();
    stopSpeaking();
    stopRingRef.current?.();
    stopRingRef.current = null;
    setPhase("ended");
    setListening(false);
    setThinking(false);
    setStatus("");
  }, [stopListening, stopSpeaking, trackSessionEvent]);

  // Ring only while the invitation is showing, and only if the browser allows it.
  useEffect(() => {
    if (phase !== "ringing") return;
    stopRingRef.current = playRingtone();
    const timer = window.setTimeout(() => {
      // Do not ring forever: the invitation stays, but goes quiet.
      stopRingRef.current?.();
      stopRingRef.current = null;
    }, 25_000);
    return () => {
      window.clearTimeout(timer);
      stopRingRef.current?.();
      stopRingRef.current = null;
    };
  }, [phase]);

  // A manual call (phone button) goes straight to the greeting.
  useEffect(() => {
    if (autoInvite || phase !== "connecting" || greetedRef.current) return;
    greetedRef.current = true;
    void answer();
  }, [answer, autoInvite, phase]);

  // Escape closes the invitation without recording a decline.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismiss]);

  // Move focus into the dialog so keyboard and screen-reader users land on it.
  useEffect(() => {
    screenReaderRef.current?.focus();
  }, [phase]);

  useEffect(
    () => () => {
      endedRef.current = true;
      stopListening();
      stopSpeaking();
    },
    [stopListening, stopSpeaking],
  );

  const whatsappHref = whatsappNumber
    ? formatWhatsAppHref(whatsappNumber, "Hello NEXTVO, NEZUKO asked me to continue here.")
    : "";

  /* ------------------------------------------------------------ invitation */
  if (phase === "ringing") {
    return (
      <div
        className="nezuko-call-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={`Incoming voice session from ${assistantName}`}
        ref={screenReaderRef}
        tabIndex={-1}
      >
        <div className="nezuko-call-card nezuko-call-incoming">
          <p className="nezuko-call-eyebrow">
            <span className="nezuko-call-ring-dot" aria-hidden="true" /> Incoming voice session
          </p>

          {/* Ringing halo: two expanding rings behind the avatar, the same visual
              language as a phone call screen, clearly labelled as a web session. */}
          <div className="nezuko-ring-stage" aria-hidden="true">
            <span className="nezuko-ring-waves">
              <span />
              <span />
              <span />
            </span>
            <span className="nezuko-call-avatar is-ringing">{assistantName.slice(0, 1)}</span>
          </div>

          <h2 className="nezuko-call-name">{assistantName}</h2>
          <p className="nezuko-call-sub">NEXTVO personal shopping assistant</p>
          <p className="nezuko-call-note">{CALL_DISCLOSURE}</p>

          <div className="nezuko-call-actions">
            <div className="nezuko-call-action">
              <button
                type="button"
                className="nezuko-call-decline"
                onClick={decline}
                aria-label="Decline the voice session"
              >
                <PhoneOff size={22} />
              </button>
              <span>Decline</span>
            </div>
            <div className="nezuko-call-action">
              <button
                type="button"
                className="nezuko-call-answer"
                onClick={() => void answer()}
                aria-label="Answer the voice session"
              >
                <Phone size={22} />
              </button>
              <span>Answer</span>
            </div>
          </div>

          <button type="button" className="nezuko-text-btn" onClick={dismiss}>
            Not now, I&apos;ll type instead
          </button>
        </div>
      </div>
    );
  }

  /* ----------------------------------------------------------------- ended */
  if (phase === "ended") {
    return (
      <div
        className="nezuko-call-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Voice session ended"
        ref={screenReaderRef}
        tabIndex={-1}
      >
        <div className="nezuko-call-card">
          <h2 className="nezuko-call-name">Voice session ended</h2>
          <p className="nezuko-call-sub">You can keep chatting with {assistantName} by text any time.</p>
          {whatsappHref && (
            <a className="nezuko-btn ghost" href={whatsappHref} target="_blank" rel="noopener noreferrer">
              Continue on WhatsApp
            </a>
          )}
          <button type="button" className="nezuko-btn" onClick={() => onClose?.()}>
            Close
          </button>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------------ live */
  const connecting = phase === "connecting";
  return (
    <div
      className="nezuko-call-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${assistantName} voice session`}
      ref={screenReaderRef}
      tabIndex={-1}
    >
      <div className="nezuko-call-card nezuko-call-live">
        <button
          type="button"
          className="nezuko-call-dismiss"
          onClick={endCall}
          aria-label="Close voice session"
        >
          <X size={18} />
        </button>

        <div className={`nezuko-call-avatar${listening ? " is-listening" : ""}`} aria-hidden="true">
          {assistantName.slice(0, 1)}
        </div>
        <h2 className="nezuko-call-name">{assistantName}</h2>
        <p className="nezuko-call-status" role="status" aria-live="polite">
          {connecting ? "Connecting…" : status || "Ready"}
        </p>

        {transcript && <p className="nezuko-call-transcript">“{transcript}”</p>}

        {lastReply && (
          <p className="nezuko-call-reply" aria-live="polite">
            {lastReply.length > 320 ? `${lastReply.slice(0, 320)}…` : lastReply}
          </p>
        )}

        {error && (
          <p className="nezuko-call-error" role="alert">
            {error}
          </p>
        )}

        {warning && <p className="nezuko-call-hint">{warning}</p>}

        {thinking && (
          <p className="nezuko-call-thinking">
            <Loader2 size={14} className="spin" aria-hidden="true" /> {assistantName} is thinking…
          </p>
        )}

        <div className="nezuko-call-controls">
          <button
            type="button"
            className={`nezuko-call-control${muted ? " is-active" : ""}`}
            onClick={() => {
              const next = !muted;
              setMuted(next);
              if (next) {
                stopListening();
                setStatus("Microphone muted.");
              } else {
                setStatus("Microphone on. Tap Speak and talk to me.");
              }
            }}
            aria-pressed={muted}
          >
            {muted ? <MicOff size={18} /> : <Mic size={18} />}
            <span>{muted ? "Unmute" : "Mute"}</span>
          </button>

          <button
            type="button"
            className={`nezuko-call-control nezuko-call-mic${listening ? " is-active" : ""}`}
            onClick={() => (listening ? stopListening() : void startListening())}
            disabled={muted || thinking || connecting}
            aria-pressed={listening}
          >
            <Mic size={22} />
            <span>{listening ? "Stop" : "Speak"}</span>
          </button>

          <button
            type="button"
            className={`nezuko-call-control${voiceReplies ? " is-active" : ""}`}
            onClick={() => {
              const next = !voiceReplies;
              setVoiceReplies(next);
              if (!next) stopSpeaking();
            }}
            aria-pressed={voiceReplies}
          >
            <Volume2 size={18} />
            <span>{voiceReplies ? "Voice on" : "Voice off"}</span>
          </button>
        </div>

        {/* Text is always available, microphone or not. */}
        <form
          className="nezuko-call-composer"
          onSubmit={(event) => {
            event.preventDefault();
            const clean = typed.trim();
            if (!clean) return;
            setTyped("");
            void sendToNezuko(clean);
          }}
        >
          <input
            value={typed}
            onChange={(event) => setTyped(event.target.value.slice(0, 600))}
            placeholder="Or type your question…"
            aria-label={`Type your question for ${assistantName}`}
            disabled={thinking}
          />
          <button type="submit" disabled={thinking || !typed.trim()}>
            Send
          </button>
        </form>

        <button type="button" className="nezuko-call-end" onClick={endCall}>
          <PhoneOff size={18} />
          <span>End session</span>
        </button>

        <p className="nezuko-call-note small">{CALL_DISCLOSURE}</p>
      </div>
    </div>
  );
}

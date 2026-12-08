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
import { formatWhatsAppHref } from "@/lib/store-settings";

/**
 * NEZUKO website voice session.
 *
 * This is an in-page voice conversation, not a telephone call. It only exists
 * while the customer has the site open — a website cannot ring a phone, wake a
 * closed tab, or reach someone after they leave. The UI says so plainly.
 *
 * Flow: invitation -> Answer/Decline -> microphone permission -> greeting ->
 * speech recognition -> existing chat API -> Fish Audio reply -> loop.
 *
 * Every step degrades gracefully. No TTS, no microphone, no speech recognition
 * and no network all still leave the customer with a working text chat, and a
 * TTS failure can never stop the invitation from appearing.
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
}

export function NezukoCall({
  assistantName = "NEZUKO",
  displayName,
  autoInvite = false,
  whatsappNumber = "",
  onAsk,
  onClose,
}: NezukoCallProps) {
  const name = firstNameOf(displayName);

  const [phase, setPhase] = useState<CallPhase>(autoInvite ? "ringing" : "connecting");
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [lastReply, setLastReply] = useState("");
  const [voiceReplies, setVoiceReplies] = useState(true);
  const [typed, setTyped] = useState("");
  const [tts, setTts] = useState<TtsProbe>({ available: false, reason: "" });

  const recogniserRef = useRef<BrowserRecognitionLike | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopRingRef = useRef<(() => void) | null>(null);
  const endedRef = useRef(false);
  const greetedRef = useRef(false);
  const screenReaderRef = useRef<HTMLDivElement | null>(null);

  // Ask the server once whether Fish Audio is usable. A failure here must never
  // block the invitation, so the error is swallowed on purpose.
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/assistant/tts", { method: "GET" })
      .then((response) => response.json())
      .then((data: { available?: boolean; problem?: string }) => {
        if (cancelled) return;
        setTts({
          available: data.available === true,
          reason: data.available === true ? "" : (data.problem ?? ""),
        });
      })
      .catch(() => {
        if (!cancelled) setTts({ available: false, reason: "" });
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

  const speak = useCallback(
    async (text: string) => {
      if (!voiceReplies || !text.trim()) return;
      stopSpeaking();

      if (text.length > 1200) {
        // Too long for one Fish Audio request; speak the opening only.
        speakWithDevice(text.slice(0, 1200));
        return;
      }

      if (tts.available) {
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
            if (blob.size > 0) {
              const audio = new Audio(URL.createObjectURL(blob));
              audioRef.current = audio;
              await audio.play();
              return;
            }
          }
          // Any non-2xx: stop trying Fish Audio for this session so the customer
          // is not made to wait on a doomed request for every reply.
          if (response.status === 402 || response.status === 502 || response.status === 501) {
            setTts({ available: false, reason: "" });
          }
        } catch {
          // Network/timeout — fall through to the device voice.
        }
      }

      if (!speakWithDevice(text)) {
        setWarning("Voice output is not available on this device. The text reply is above.");
      }
    },
    [speakWithDevice, stopSpeaking, tts.available, voiceReplies],
  );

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

  const startListening = useCallback(() => {
    if (muted || thinking || endedRef.current) return;
    stopSpeaking();

    const recogniser = createBrowserRecogniser();
    if (!recogniser) {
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
  }, [muted, sendToNezuko, stopListening, stopSpeaking, thinking]);

  /** Answer: ask for the mic, then greet by name and start the loop. */
  const answer = useCallback(async () => {
    setPhase("connecting");
    setError("");
    setWarning("");
    setStatus("Connecting…");
    stopRingRef.current?.();
    stopRingRef.current = null;
    endedRef.current = false;
    markCallAnswered();

    // Permission is requested explicitly so the browser prompt appears in
    // response to a tap, not out of nowhere.
    let permission: "granted" | "denied" | "unavailable" = "granted";
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }
    } catch (issue) {
      const issueName = issue instanceof Error ? issue.name : "";
      permission = issueName === "NotAllowedError" ? "denied" : "unavailable";
    }

    setPhase("live");
    if (permission === "denied") {
      setError(
        "Microphone access is blocked, so I can't hear you — but I can still help by text. Allow the microphone in your browser settings to talk.",
      );
    } else if (permission === "unavailable") {
      setError("No microphone was found on this device. You can still chat by text.");
    }

    const greeting = GREETING(name);
    setLastReply(greeting);
    setStatus("Tap the microphone and speak.");
    await speak(greeting);
    // Fire-and-forget: the invitation must not wait on TTS to finish.
    if (!permission || permission === "granted") {
      setStatus("Tap the microphone and speak.");
    }
  }, [name, speak]);

  const decline = useCallback(() => {
    // A real decline: respect it for a full week.
    markCallDeclined();
    stopRingRef.current?.();
    stopRingRef.current = null;
    endedRef.current = true;
    stopSpeaking();
    setPhase("ended");
    setStatus("");
  }, [stopSpeaking]);

  const endCall = useCallback(() => {
    endedRef.current = true;
    stopListening();
    stopSpeaking();
    stopRingRef.current?.();
    stopRingRef.current = null;
    setPhase("ended");
    setListening(false);
    setThinking(false);
    setStatus("");
  }, [stopListening, stopSpeaking]);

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

  // A manual call (phone button) goes straight to connecting + greeting.
  useEffect(() => {
    if (autoInvite || phase !== "connecting" || greetedRef.current) return;
    greetedRef.current = true;
    void answer();
  }, [answer, autoInvite, phase]);

  // Escape closes the invitation without recording a decline.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
          <div className="nezuko-call-avatar is-ringing" aria-hidden="true">
            {assistantName.slice(0, 1)}
          </div>
          <p className="nezuko-call-eyebrow">
            <span className="nezuko-call-ring-dot" aria-hidden="true" /> Incoming voice session
          </p>
          <h2 className="nezuko-call-name">{assistantName}</h2>
          <p className="nezuko-call-sub">NEXTVO personal shopping assistant</p>
          <p className="nezuko-call-note">{CALL_DISCLOSURE}</p>
          <div className="nezuko-call-actions">
            <button type="button" className="nezuko-call-decline" onClick={decline}>
              <PhoneOff size={20} />
              <span>Decline</span>
            </button>
            <button type="button" className="nezuko-call-answer" onClick={() => void answer()}>
              <Phone size={20} />
              <span>Answer</span>
            </button>
          </div>
          <button type="button" className="nezuko-text-btn" onClick={() => onClose?.()}>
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
                setStatus("Microphone on. Tap the microphone and speak.");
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
            onClick={() => (listening ? stopListening() : startListening())}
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

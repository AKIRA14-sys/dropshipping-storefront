"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff, Loader2, Volume2, X } from "lucide-react";
import {
  createBrowserRecogniser,
  describeSpeechError,
  readTranscript,
  type BrowserRecognitionLike,
} from "@/lib/speech-to-text";
import { markCallOffered, shouldOfferCall } from "@/lib/call-session";

/**
 * NEZUKO website voice session.
 *
 * This is an in-page voice conversation, not a telephone call. It only exists
 * while the customer has the site open — a website cannot ring a phone or wake a
 * closed tab, and nothing here claims otherwise.
 *
 * Flow: incoming-call invitation -> Answer/Decline -> microphone permission ->
 * speech recognition -> existing chat API -> Fish Audio reply -> loop.
 *
 * Every step degrades gracefully: no mic, no speech recognition, or no TTS all
 * leave the customer with a working text chat.
 */

export type CallPhase = "idle" | "ringing" | "connecting" | "live" | "ended";

export interface NezukoCallProps {
  /** Customer's registered display name, used in the greeting. */
  displayName?: string | null;
  /** Opens the invitation automatically once per device. */
  autoInvite?: boolean;
  /** Sends a message to NEZUKO and returns her reply text. */
  onAsk: (message: string) => Promise<string | null>;
  onClose?: () => void;
}

const GREETING = (name: string) =>
  `Hello ${name}! Welcome to NEXTVO Store. I'm NEZUKO, your personal shopping assistant. How can I help you today?`;

/** A short two-tone ring, synthesised so no audio asset is required. */
function playRingtone(): (() => void) | null {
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

export function NezukoCall({ displayName, autoInvite = false, onAsk, onClose }: NezukoCallProps) {
  const name = (displayName ?? "").trim().split(/\s+/)[0] || "there";
  const [phase, setPhase] = useState<CallPhase>("idle");
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [lastReply, setLastReply] = useState("");
  const [voiceReplies, setVoiceReplies] = useState(true);
  const [ttsAvailable, setTtsAvailable] = useState(false);

  const recogniserRef = useRef<BrowserRecognitionLike | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopRingRef = useRef<(() => void) | null>(null);
  const endedRef = useRef(false);

  // Never interrupt a customer who already declined.
  const [inviteAllowed] = useState(() => (autoInvite ? shouldOfferCall() : true));

  useEffect(() => {
    void fetch("/api/assistant/tts", { method: "GET" })
      .then((response) => response.json())
      .then((data: { available?: boolean }) => setTtsAvailable(data.available === true))
      .catch(() => setTtsAvailable(false));
  }, []);

  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      URL.revokeObjectURL(audioRef.current.src);
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  const speak = useCallback(
    async (text: string) => {
      if (!voiceReplies || !text.trim()) return;
      stopSpeaking();

      if (ttsAvailable) {
        try {
          const response = await fetch("/api/assistant/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
          });
          if (response.ok) {
            const blob = await response.blob();
            const audio = new Audio(URL.createObjectURL(blob));
            audioRef.current = audio;
            await audio.play();
            return;
          }
        } catch {
          // fall through to the device voice
        }
      }

      // Device speech synthesis: no key, no cost, works offline.
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1;
        utterance.pitch = 1.1;
        window.speechSynthesis.speak(utterance);
      }
    },
    [stopSpeaking, ttsAvailable, voiceReplies],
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
    setStatus("Connecting…");
    stopRingRef.current?.();
    stopRingRef.current = null;
    endedRef.current = false;

    // Permission is requested explicitly so the browser prompt appears in
    // response to a tap, not out of nowhere.
    let permission = "granted";
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }
    } catch (issue) {
      const name = issue instanceof Error ? issue.name : "";
      permission = name === "NotAllowedError" ? "denied" : "unavailable";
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
  }, [name, speak]);

  const decline = useCallback(() => {
    markCallOffered();
    stopRingRef.current?.();
    stopRingRef.current = null;
    setPhase("ended");
    setStatus("");
    onClose?.();
  }, [onClose]);

  const endCall = useCallback(() => {
    endedRef.current = true;
    stopListening();
    stopSpeaking();
    setPhase("ended");
    setListening(false);
    setThinking(false);
    setStatus("");
    onClose?.();
  }, [onClose, stopListening, stopSpeaking]);

  // Ring only while the invitation is showing, and only if the browser allows it.
  useEffect(() => {
    if (phase !== "ringing") return;
    stopRingRef.current = playRingtone();
    const timer = setTimeout(() => {
      // Do not ring forever: after 25s the invitation stays but goes silent.
      stopRingRef.current?.();
      stopRingRef.current = null;
    }, 25_000);
    return () => {
      clearTimeout(timer);
      stopRingRef.current?.();
      stopRingRef.current = null;
    };
  }, [phase]);

  useEffect(() => {
    if (phase === "idle" && inviteAllowed) setPhase("ringing");
  }, [inviteAllowed, phase]);

  useEffect(
    () => () => {
      endedRef.current = true;
      stopListening();
      stopSpeaking();
    },
    [stopListening, stopSpeaking],
  );

  if (phase === "idle" || (phase === "ringing" && !inviteAllowed)) return null;

  /* ------------------------------------------------------------ invitation */
  if (phase === "ringing") {
    return (
      <div className="nezuko-call-overlay" role="dialog" aria-modal="true" aria-label="Incoming NEZUKO call">
        <div className="nezuko-call-card nezuko-call-incoming">
          <button type="button" className="nezuko-call-dismiss" onClick={decline} aria-label="Dismiss">
            <X size={18} />
          </button>
          <div className="nezuko-call-avatar" aria-hidden="true">
            N
          </div>
          <p className="nezuko-call-eyebrow">Incoming voice session</p>
          <h2 className="nezuko-call-name">NEZUKO</h2>
          <p className="nezuko-call-sub">NEXTVO personal shopping assistant</p>
          <p className="nezuko-call-note">
            A voice chat inside this page — not a phone call. It stops when you close the site.
          </p>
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
        </div>
      </div>
    );
  }

  /* ----------------------------------------------------------------- ended */
  if (phase === "ended") {
    return (
      <div className="nezuko-call-overlay" role="dialog" aria-modal="true" aria-label="Call ended">
        <div className="nezuko-call-card">
          <h2 className="nezuko-call-name">Call ended</h2>
          <p className="nezuko-call-sub">You can keep chatting with NEZUKO by text any time.</p>
          <button type="button" className="button button-dark" onClick={() => onClose?.()}>
            Close
          </button>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------------ live */
  return (
    <div className="nezuko-call-overlay" role="dialog" aria-modal="true" aria-label="NEZUKO voice session">
      <div className="nezuko-call-card nezuko-call-live">
        <div className={`nezuko-call-avatar${listening ? " is-listening" : ""}`} aria-hidden="true">
          N
        </div>
        <h2 className="nezuko-call-name">NEZUKO</h2>
        <p className="nezuko-call-status" role="status" aria-live="polite">
          {phase === "connecting" ? "Connecting…" : status || "Ready"}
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

        {thinking && (
          <p className="nezuko-call-thinking">
            <Loader2 size={14} className="spin" aria-hidden="true" /> NEZUKO is thinking…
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
            disabled={muted || thinking}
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

        <button type="button" className="nezuko-call-end" onClick={endCall}>
          <PhoneOff size={18} />
          <span>End call</span>
        </button>
      </div>
    </div>
  );
}

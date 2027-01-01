/**
 * Pure helpers for the assistant pipeline: per-task timeouts, retry policy,
 * Retry-After parsing, an SSE parser that tolerates split chunks, and
 * fire-and-forget analytics with explicit error handling.
 *
 * No network I/O happens here, so everything is unit-testable.
 */

export type TimedTask = "fast" | "chat" | "reasoning" | "compare" | "voice-script" | "vision";

/** Timeout budget per task kind, in milliseconds. */
export const TASK_TIMEOUT_MS: Record<TimedTask, { min: number; max: number; default: number }> = {
  fast: { min: 8_000, max: 12_000, default: 10_000 },
  chat: { min: 12_000, max: 15_000, default: 13_000 },
  compare: { min: 12_000, max: 15_000, default: 13_000 },
  "voice-script": { min: 12_000, max: 15_000, default: 13_000 },
  reasoning: { min: 20_000, max: 20_000, default: 20_000 },
  vision: { min: 20_000, max: 20_000, default: 20_000 },
};

/** Clamp a caller-supplied timeout into the task's allowed window. */
export function resolveTaskTimeout(task: TimedTask, requested?: number): number {
  const window = TASK_TIMEOUT_MS[task];
  if (!requested || !Number.isFinite(requested)) return window.default;
  return Math.min(window.max, Math.max(window.min, Math.round(requested)));
}

/** Retry only errors that are plausibly transient. */
export type FailureKind = "timeout" | "network" | "rate_limit" | "server" | "auth" | "bad_request" | "other";

export function classifyHttpStatus(status: number): FailureKind {
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 403) return "auth";
  if (status >= 500) return "server";
  if (status >= 400) return "bad_request";
  return "other";
}

export function isTransient(kind: FailureKind): boolean {
  return kind === "timeout" || kind === "network" || kind === "rate_limit" || kind === "server";
}

/** Backoff for retry `attempt` (1-based), honouring Retry-After when given. */
export interface RetryDecision {
  retry: boolean;
  waitMs: number;
  reason: string;
}

export const MAX_RETRY_WAIT_MS = 2_500;

export function decideRetry(input: {
  kind: FailureKind;
  attempt: number;
  maxAttempts: number;
  retryAfterMs?: number | null;
  remainingBudgetMs: number;
}): RetryDecision {
  if (!isTransient(input.kind)) return { retry: false, waitMs: 0, reason: `not retryable: ${input.kind}` };
  // A provider that timed out is slow, not flaky: fail over rather than spend
  // the remaining budget waiting on it again.
  if (input.kind === "timeout") return { retry: false, waitMs: 0, reason: "timed out; failing over" };
  if (input.attempt >= input.maxAttempts) return { retry: false, waitMs: 0, reason: "attempts exhausted" };
  const base = 400 * 2 ** (input.attempt - 1);
  const wanted = input.retryAfterMs ?? base;
  // A Retry-After beyond the cap means fail over now rather than wait.
  if (input.retryAfterMs != null && input.retryAfterMs > MAX_RETRY_WAIT_MS) {
    return { retry: false, waitMs: 0, reason: "retry-after exceeds cap; failing over" };
  }
  const waitMs = Math.min(MAX_RETRY_WAIT_MS, Math.max(0, wanted));
  if (waitMs + 500 >= input.remainingBudgetMs) {
    return { retry: false, waitMs: 0, reason: "insufficient budget for retry" };
  }
  return { retry: true, waitMs, reason: `transient: ${input.kind}` };
}

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

/**
 * Incremental SSE parser for OpenAI-compatible streams.
 * Accepts arbitrary chunk boundaries; yields each complete `data:` payload.
 */
export class SseParser {
  private buffer = "";

  push(chunk: string): string[] {
    this.buffer += chunk;
    const events: string[] = [];
    let index: number;
    while ((index = this.buffer.search(/\r\n\r\n|\n\n|\r\r/)) !== -1) {
      const raw = this.buffer.slice(0, index);
      const sep = this.buffer.slice(index).match(/^(\r\n\r\n|\n\n|\r\r)/)?.[0] ?? "\n\n";
      this.buffer = this.buffer.slice(index + sep.length);
      const data = extractData(raw);
      if (data !== null) events.push(data);
    }
    return events;
  }

  /** Flush a trailing event that had no terminating blank line. */
  end(): string[] {
    const rest = this.buffer;
    this.buffer = "";
    const data = extractData(rest);
    return data === null ? [] : [data];
  }
}

function extractData(block: string): string | null {
  const lines = block.split(/\r\n|\n|\r/);
  const data: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) data.push(line.slice(5).startsWith(" ") ? line.slice(6) : line.slice(5));
  }
  return data.length ? data.join("\n") : null;
}

export interface StreamDelta {
  text: string;
  done: boolean;
}

/** Turn one SSE `data:` payload from a chat-completions stream into a text delta. */
export function parseChatDelta(payload: string): StreamDelta {
  if (payload.trim() === "[DONE]") return { text: "", done: true };
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    throw new Error("malformed stream chunk");
  }
  const choice = (json as { choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[] })
    .choices?.[0];
  const content = choice?.delta?.content;
  return {
    text: typeof content === "string" ? content : "",
    done: choice?.finish_reason != null,
  };
}

/**
 * Analytics must never sit on the reply's critical path and must never
 * become an unhandled rejection. Failures are counted and logged with a
 * reason code only (no payloads).
 */
export interface AnalyticsSink {
  failures: number;
  lastError: string | null;
}

export const analyticsSink: AnalyticsSink = { failures: 0, lastError: null };

export function recordInBackground(
  write: () => Promise<unknown>,
  sink: AnalyticsSink = analyticsSink,
): void {
  let pending: Promise<unknown>;
  try {
    pending = Promise.resolve(write());
  } catch (error) {
    noteFailure(sink, error);
    return;
  }
  pending.then(
    () => undefined,
    (error: unknown) => noteFailure(sink, error),
  );
}

function noteFailure(sink: AnalyticsSink, error: unknown) {
  sink.failures += 1;
  sink.lastError = error instanceof Error ? error.name : "unknown";
  console.error(`[ai-analytics] write failed (${sink.lastError}); total failures=${sink.failures}`);
}

/* ------------------------------------------------------------------ gating */

/**
 * Streams model text to the customer only once it has passed a safety check.
 *
 * The guard (for NEXTVO: no invented naira figures, no supplier names) needs
 * the text up to a point before that text may be shown. So deltas are held
 * until a sentence ends, and a sentence is emitted only if the guard passes on
 * everything up to it. Once the guard blocks, nothing more is emitted. The
 * caller's final, fully guarded reply is authoritative: clients replace the
 * streamed text with it when the stream ends.
 */
export class ReplyGate {
  private raw = "";
  private emitted = "";
  private halted = false;

  constructor(private readonly blocks: (text: string) => boolean) {}

  /** Returns the text that is safe to show now (possibly empty). */
  push(delta: string): string {
    if (this.halted || !delta) return "";
    this.raw += delta;
    const cut = lastSentenceEnd(this.raw);
    if (cut <= this.emitted.length) return "";
    const candidate = this.raw.slice(0, cut);
    if (this.blocks(candidate)) {
      this.halted = true;
      return "";
    }
    const fresh = candidate.slice(this.emitted.length);
    this.emitted = candidate;
    return fresh;
  }

  get emittedText(): string {
    return this.emitted;
  }
}

/** Index just past the last sentence boundary (. ! ? followed by space/end, or a newline). */
export function lastSentenceEnd(text: string): number {
  const boundary = /[.!?](?=\s|$)|\n/g;
  let end = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(text)) !== null) end = match.index + match[0].length;
  return end;
}

/* ---------------------------------------------------------- NDJSON (client) */

/** Incremental NDJSON parser used by the browser to read streamed replies. */
export class NdjsonParser {
  private buffer = "";

  push(chunk: string): unknown[] {
    this.buffer += chunk;
    const events: unknown[] = [];
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) events.push(parseLine(line));
    }
    return events;
  }

  end(): unknown[] {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest ? [parseLine(rest)] : [];
  }
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error("malformed stream event");
  }
}

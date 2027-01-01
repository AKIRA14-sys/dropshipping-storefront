import { describe, expect, it, vi } from "vitest";
import {
  SseParser,
  analyticsSink,
  classifyHttpStatus,
  decideRetry,
  parseChatDelta,
  parseRetryAfter,
  recordInBackground,
  resolveTaskTimeout,
  MAX_RETRY_WAIT_MS,
  type AnalyticsSink,
} from "@/lib/ai-stream";

describe("task timeouts", () => {
  it("clamps requested timeouts into each task window", () => {
    expect(resolveTaskTimeout("fast", 1_000)).toBe(8_000);
    expect(resolveTaskTimeout("fast", 60_000)).toBe(12_000);
    expect(resolveTaskTimeout("chat", 1_000)).toBe(12_000);
    expect(resolveTaskTimeout("chat", 60_000)).toBe(15_000);
    expect(resolveTaskTimeout("reasoning", 5_000)).toBe(20_000);
    expect(resolveTaskTimeout("vision", undefined)).toBe(20_000);
  });
});

describe("retry policy", () => {
  it("classifies statuses, with 408 as a timeout", () => {
    expect(classifyHttpStatus(408)).toBe("timeout");
    expect(classifyHttpStatus(429)).toBe("rate_limit");
    expect(classifyHttpStatus(503)).toBe("server");
    expect(classifyHttpStatus(401)).toBe("auth");
    expect(classifyHttpStatus(404)).toBe("bad_request");
  });

  it("never retries auth or bad-request failures", () => {
    const d = decideRetry({ kind: "auth", attempt: 1, maxAttempts: 2, remainingBudgetMs: 20_000 });
    expect(d.retry).toBe(false);
  });

  it("retries a transient failure once within budget", () => {
    const d = decideRetry({ kind: "server", attempt: 1, maxAttempts: 2, remainingBudgetMs: 20_000 });
    expect(d).toMatchObject({ retry: true, waitMs: 400 });
  });

  it("fails over instead of waiting when Retry-After is above the cap", () => {
    const d = decideRetry({
      kind: "rate_limit",
      attempt: 1,
      maxAttempts: 2,
      retryAfterMs: 30_000,
      remainingBudgetMs: 20_000,
    });
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/failing over/);
  });

  it("honours a Retry-After within the cap and caps the wait", () => {
    const d = decideRetry({
      kind: "rate_limit",
      attempt: 1,
      maxAttempts: 2,
      retryAfterMs: 1_000,
      remainingBudgetMs: 20_000,
    });
    expect(d).toMatchObject({ retry: true, waitMs: 1_000 });
    expect(MAX_RETRY_WAIT_MS).toBe(2_500);
  });

  it("does not retry when the remaining budget is too small", () => {
    const d = decideRetry({ kind: "timeout", attempt: 1, maxAttempts: 2, remainingBudgetMs: 600 });
    expect(d.retry).toBe(false);
  });

  it("parses Retry-After in seconds and HTTP-date form", () => {
    expect(parseRetryAfter("2", 0)).toBe(2_000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6_000);
    expect(parseRetryAfter("nonsense", 0)).toBeNull();
    expect(parseRetryAfter(null, 0)).toBeNull();
  });
});

describe("SSE parser", () => {
  it("joins events split across arbitrary chunk boundaries", () => {
    const parser = new SseParser();
    const wire = 'data: {"a":1}\n\ndata: {"a":2}\n\ndata: [DONE]\n\n';
    const events: string[] = [];
    for (const ch of wire) events.push(...parser.push(ch));
    expect(events).toEqual(['{"a":1}', '{"a":2}', "[DONE]"]);
  });

  it("handles CRLF line endings and ignores comment lines", () => {
    const parser = new SseParser();
    const events = parser.push(": keep-alive\r\ndata: hello\r\n\r\n");
    expect(events).toEqual(["hello"]);
  });

  it("flushes a trailing event that lacks a blank line", () => {
    const parser = new SseParser();
    expect(parser.push("data: tail")).toEqual([]);
    expect(parser.end()).toEqual(["tail"]);
  });
});

describe("chat delta parsing", () => {
  it("extracts content and detects finish", () => {
    expect(parseChatDelta('{"choices":[{"delta":{"content":"Hi"}}]}')).toEqual({ text: "Hi", done: false });
    expect(parseChatDelta('{"choices":[{"delta":{},"finish_reason":"stop"}]}')).toEqual({
      text: "",
      done: true,
    });
    expect(parseChatDelta("[DONE]")).toEqual({ text: "", done: true });
  });

  it("throws on a malformed chunk so the caller can fail over", () => {
    expect(() => parseChatDelta("{not json")).toThrow(/malformed/);
  });
});

describe("analytics off the critical path", () => {
  it("does not await the write and resolves immediately", async () => {
    let resolved = false;
    const write = vi.fn(() => new Promise<void>((r) => setTimeout(() => {
      resolved = true;
      r();
    }, 50)));
    recordInBackground(write, { failures: 0, lastError: null });
    expect(write).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(false);
  });

  it("counts a rejected write without an unhandled rejection", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sink: AnalyticsSink = { failures: 0, lastError: null };
    recordInBackground(() => Promise.reject(new TypeError("db down")), sink);
    await new Promise((r) => setTimeout(r, 0));
    expect(sink.failures).toBe(1);
    expect(sink.lastError).toBe("TypeError");
    warn.mockRestore();
  });

  it("counts a synchronous throw without propagating it", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sink: AnalyticsSink = { failures: 0, lastError: null };
    expect(() =>
      recordInBackground(() => {
        throw new Error("boom");
      }, sink),
    ).not.toThrow();
    expect(sink.failures).toBe(1);
    warn.mockRestore();
  });

  it("exposes a shared default sink", () => {
    expect(analyticsSink).toMatchObject({ failures: expect.any(Number) });
  });
});

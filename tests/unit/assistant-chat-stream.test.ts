import { afterEach, describe, expect, it, vi } from "vitest";
import { requestChatStream } from "@/lib/assistant-chat-stream";

/** The browser consumer of `/api/assistant` chat streams. `fetch` is stubbed. */

afterEach(() => {
  vi.unstubAllGlobals();
});

function ndjsonResponse(lines: unknown[], pieceSize = 6): Response {
  const wire = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < wire.length; index += pieceSize) {
        controller.enqueue(encoder.encode(wire.slice(index, index + pieceSize)));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson; charset=utf-8" } });
}

const baseBody = { message: "Any blenders?", history: [], deviceToken: "a".repeat(24) };

describe("requestChatStream", () => {
  it("sends stream:true and calls onDelta for each streamed piece", async () => {
    const fetchSpy = vi.fn(async () =>
      ndjsonResponse([
        { type: "delta", text: "Yes. " },
        { type: "delta", text: "We have one." },
        { type: "done", reply: "Yes. We have one.", products: [], handoff: false, source: "model" },
      ]),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const pieces: string[] = [];

    const result = await requestChatStream(baseBody, { onDelta: (text) => pieces.push(text) });

    const sent = JSON.parse(String((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent).toMatchObject({ action: "chat", stream: true, message: "Any blenders?" });
    expect(pieces.join("")).toBe("Yes. We have one.");
    expect(result.streamed).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.json?.reply).toBe("Yes. We have one.");
  });

  it("returns the done payload as authoritative, even when it differs from the streamed text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "delta", text: "It is ₦1 today." },
          { type: "done", reply: "Let me check that with the team on WhatsApp.", handoff: true },
        ]),
      ),
    );
    const result = await requestChatStream(baseBody, { onDelta: () => undefined });
    expect(result.json?.reply).toBe("Let me check that with the team on WhatsApp.");
    expect(result.json?.handoff).toBe(true);
  });

  it("reports a streamed error event as a failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ndjsonResponse([{ type: "error", error: "NEZUKO could not reply just now." }])),
    );
    const result = await requestChatStream(baseBody, { onDelta: () => undefined });
    expect(result.ok).toBe(false);
    expect(result.json?.error).toMatch(/could not reply/);
  });

  it("falls back to a plain JSON reply from an older server or a validation error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Too many messages." }), {
            status: 429,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const pieces: string[] = [];
    const result = await requestChatStream(baseBody, { onDelta: (text) => pieces.push(text) });
    expect(result.ok).toBe(false);
    expect(result.streamed).toBe(false);
    expect(result.json?.error).toBe("Too many messages.");
    expect(pieces).toEqual([]);
  });

  it("passes the abort signal through so leaving the page cancels the read", async () => {
    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeDefined();
      return ndjsonResponse([{ type: "done", reply: "ok" }]);
    });
    vi.stubGlobal("fetch", fetchSpy);
    const controller = new AbortController();
    await requestChatStream(baseBody, { onDelta: () => undefined, signal: controller.signal });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

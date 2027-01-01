import { NdjsonParser } from "@/lib/ai-stream";

export interface ChatStreamResult {
  ok: boolean;
  status: number;
  /** The final payload (same shape as a non-streaming reply), or an error object. */
  json: Record<string, unknown> | null;
  /** True when the reply arrived as a live stream. */
  streamed: boolean;
}

/**
 * Sends one chat turn with `stream: true` and reads the NDJSON reply.
 *
 * Deltas reach `onDelta` as they arrive. The `done` event is authoritative and
 * replaces anything streamed. If the server answers with plain JSON (an older
 * deployment, a validation error, or a rate limit), the JSON is returned as-is.
 * Aborting `signal` cancels the read, and the server then stops the model call.
 */
export async function requestChatStream(
  body: Record<string, unknown>,
  options: { onDelta: (text: string) => void; signal?: AbortSignal },
): Promise<ChatStreamResult> {
  const response = await fetch("/api/assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
    body: JSON.stringify({ ...body, action: "chat", stream: true }),
    signal: options.signal,
  });

  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("application/x-ndjson") || !response.body) {
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, json, streamed: false };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new NdjsonParser();
  let final: Record<string, unknown> | null = null;
  let failed = false;

  const handle = (events: unknown[]) => {
    for (const raw of events) {
      const event = raw as { type?: string; text?: unknown } & Record<string, unknown>;
      if (event.type === "delta" && typeof event.text === "string") {
        options.onDelta(event.text);
      } else if (event.type === "done") {
        const { type: _type, ...payload } = event;
        final = payload;
      } else if (event.type === "error") {
        failed = true;
        final = { error: typeof event.error === "string" ? event.error : "NEZUKO could not reply just now." };
      }
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      handle(parser.push(decoder.decode(value, { stream: true })));
    }
    handle(parser.push(decoder.decode()));
    handle(parser.end());
  } finally {
    reader.releaseLock();
  }

  if (!final || failed) {
    return { ok: false, status: response.status, json: final, streamed: true };
  }
  return { ok: response.ok, status: response.status, json: final, streamed: true };
}

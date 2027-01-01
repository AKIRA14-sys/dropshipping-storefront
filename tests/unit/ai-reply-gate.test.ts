import { describe, expect, it } from "vitest";
import { NdjsonParser, ReplyGate, SseParser, lastSentenceEnd } from "@/lib/ai-stream";

/** A stand-in guard: blocks any sentence quoting a figure the catalogue does not have. */
const blocksUnknownPrice = (text: string) => /₦\s?999999/.test(text);

describe("ReplyGate", () => {
  it("emits complete sentences as they close, not partial words", () => {
    const gate = new ReplyGate(blocksUnknownPrice);
    const out = ["Yes", ", we ", "stock it.", " It ships", " fast."].map((part) => gate.push(part)).join("");
    expect(out).toBe("Yes, we stock it. It ships fast.");
  });

  it("holds back a trailing fragment until its sentence ends", () => {
    const gate = new ReplyGate(blocksUnknownPrice);
    expect(gate.push("It costs ₦5,0")).toBe("");
    expect(gate.push("00 today")).toBe("");
  });

  it("stops emitting once a sentence would quote an unknown price", () => {
    const gate = new ReplyGate(blocksUnknownPrice);
    const first = gate.push("The blender is here. ");
    const blocked = gate.push("It is ₦999999 today. ");
    const after = gate.push("Buy now!");
    expect(first).toBe("The blender is here.");
    expect(blocked).toBe("");
    expect(after).toBe("");
    // What the customer saw is a safe prefix of the reply, never the blocked figure.
    expect(gate.emittedText).not.toContain("999999");
  });

  it("keeps the streamed text identical when input arrives one character at a time", () => {
    const gate = new ReplyGate(blocksUnknownPrice);
    const text = "One. Two. Three.";
    const emitted = [...text].map((char) => gate.push(char)).join("");
    expect(emitted).toBe(text);
  });
});

describe("lastSentenceEnd", () => {
  it("finds the last boundary, treating newlines as boundaries", () => {
    expect(lastSentenceEnd("No boundary yet")).toBe(0);
    expect(lastSentenceEnd("First. Second")).toBe(6);
    expect(lastSentenceEnd("Line one\nLine two")).toBe(9);
  });

  it("does not split a decimal or a thousands separator", () => {
    expect(lastSentenceEnd("Costs 5,000.50 naira")).toBe(0);
  });
});

describe("NdjsonParser", () => {
  it("parses events split across chunk boundaries", () => {
    const parser = new NdjsonParser();
    const wire = '{"type":"delta","text":"Hi"}\n{"type":"done","reply":"Hi"}\n';
    const events: unknown[] = [];
    for (const ch of wire) events.push(...parser.push(ch));
    expect(events).toEqual([
      { type: "delta", text: "Hi" },
      { type: "done", reply: "Hi" },
    ]);
  });

  it("flushes a final event without a trailing newline", () => {
    const parser = new NdjsonParser();
    expect(parser.push('{"type":"done"}')).toEqual([]);
    expect(parser.end()).toEqual([{ type: "done" }]);
  });

  it("throws on a malformed line rather than guessing", () => {
    const parser = new NdjsonParser();
    expect(() => parser.push("{broken\n")).toThrow(/malformed/);
  });
});

describe("SseParser regression", () => {
  it("keeps data that contains a colon and spaces intact", () => {
    const parser = new SseParser();
    expect(parser.push('data: {"text":"a: b"}\n\n')).toEqual(['{"text":"a: b"}']);
  });
});

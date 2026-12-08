import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { NezukoCall, GREETING, firstNameOf } from "@/components/assistant/NezukoCall";
import { resetCallInvitation } from "@/lib/call-session";

/**
 * Regression tests for the microphone and voice bugs.
 *
 * Reported symptoms:
 *   1. "the website blocked microphone access" — getUserMedia was called from an
 *      effect (and with no gesture at all on the phone-button path), so the
 *      browser refused it.
 *   2. "she used a voice that I didn't pick" then later "she answered with the
 *      voice I chose" — the greeting was synthesised after Answer, and the race
 *      fell back to the device voice for the first line only.
 */

const askStub = vi.fn(async () => "We deliver to Challenge in 1–2 days.");

function mockTts(available = true) {
  const fetchSpy = vi.fn(async (url: string) => {
    if (String(url).includes("/api/assistant/tts")) {
      if (available) {
        return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ error: "no" }), { status: 501 });
    }
    return new Response("{}", { status: 200 });
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

beforeEach(() => {
  resetCallInvitation();
  askStub.mockClear();
});

afterEach(() => {
  cleanup();
  resetCallInvitation();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("microphone permission is never requested without a tap", () => {
  it("does not call getUserMedia when the invitation appears", async () => {
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });
    mockTts(true);

    render(<NezukoCall assistantName="NEZUKO" autoInvite onAsk={askStub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(screen.getByText(/incoming voice session/i)).toBeTruthy();
    // The whole point: merely ringing must not ask for the microphone.
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("does not call getUserMedia when the session opens via the phone button", async () => {
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });
    mockTts(true);

    // autoInvite=false is the phone-button path.
    render(<NezukoCall assistantName="NEZUKO" displayName="Chidi" onAsk={askStub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    // Greeting happened, but no permission prompt was forced on the customer.
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("requests the microphone only after the customer taps Speak", async () => {
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });
    mockTts(true);

    render(<NezukoCall assistantName="NEZUKO" displayName="Chidi" onAsk={askStub} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /speak/i })).toBeTruthy());

    await act(async () => {
      screen.getByRole("button", { name: /speak/i }).click();
    });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("keeps text input usable after the microphone is refused", async () => {
    const denied = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn(async () => Promise.reject(denied)) },
      configurable: true,
    });
    mockTts(true);

    render(<NezukoCall assistantName="NEZUKO" displayName="Chidi" onAsk={askStub} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /speak/i })).toBeTruthy());

    await act(async () => {
      screen.getByRole("button", { name: /speak/i }).click();
    });

    await waitFor(() => expect(screen.getByText(/microphone access was blocked/i)).toBeTruthy());
    // The escape hatch must still be there.
    expect(screen.getByPlaceholderText(/or type your question/i)).toBeTruthy();
  });
});

describe("the chosen voice speaks the greeting", () => {
  it("preloads the greeting while the invitation is still ringing", async () => {
    mockTts(true);
    const fetchSpy = vi.mocked(fetch);

    render(<NezukoCall assistantName="NEZUKO" displayName="Chidi" autoInvite onAsk={askStub} />);

    // A POST to the TTS endpoint must happen before Answer is pressed, so the
    // chosen voice is ready and the device voice never speaks the first line.
    await waitFor(() => {
      const posts = fetchSpy.mock.calls.filter(
        ([url, init]) =>
          String(url).includes("/api/assistant/tts") && (init as RequestInit)?.method === "POST",
      );
      expect(posts.length).toBeGreaterThan(0);
      const body = JSON.parse(String((posts[0][1] as RequestInit).body));
      expect(body.text).toBe(GREETING("Chidi"));
    });
  });

  it("builds the greeting from the saved first name", () => {
    expect(firstNameOf("Chidi Okeke")).toBe("Chidi");
    expect(firstNameOf("  amaka  ")).toBe("amaka");
    expect(firstNameOf("")).toBe("there");
    expect(firstNameOf(null)).toBe("there");
    expect(GREETING("Chidi")).toBe(
      "Hello Chidi! Welcome to NEXTVO Store. I'm NEZUKO, your personal shopping assistant. How can I help you today?",
    );
  });

  it("still rings when Fish Audio is not configured", async () => {
    mockTts(false);
    render(<NezukoCall assistantName="NEZUKO" displayName="Chidi" autoInvite onAsk={askStub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    // A failed preload must never stop the invitation from appearing.
    expect(screen.getByText(/incoming voice session/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /answer the voice session/i })).toBeTruthy();
  });
});

describe("incoming-call presentation", () => {
  it("renders labelled Answer and Decline controls", () => {
    mockTts(true);
    render(<NezukoCall assistantName="NEZUKO" autoInvite onAsk={askStub} />);
    expect(screen.getByText(/incoming voice session/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /answer the voice session/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /decline the voice session/i })).toBeTruthy();
    expect(screen.getByText("Answer")).toBeTruthy();
    expect(screen.getByText("Decline")).toBeTruthy();
  });

  it("says plainly that it is not a phone call", () => {
    mockTts(true);
    render(<NezukoCall assistantName="NEZUKO" autoInvite onAsk={askStub} />);
    expect(screen.getByText(/cannot ring your phone/i)).toBeTruthy();
  });
});

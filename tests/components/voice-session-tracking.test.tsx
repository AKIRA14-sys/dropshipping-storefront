import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { NezukoCall } from "@/components/assistant/NezukoCall";
import { NezukoInvitationHost } from "@/components/assistant/NezukoInvitationHost";
import { releaseInvitationSlot, resetCallInvitation } from "@/lib/call-session";

/**
 * Voice-session lifecycle tracking, from the customer's point of view:
 * offered → (declined | ignored | answered) → (ended | failed).
 *
 * Tracking is fire-and-forget, so these tests inspect the POST bodies sent to
 * /api/assistant/voice-session. No conversation content may appear in them.
 */

const SESSION_ID = "99999999-8888-4777-8666-555555555555";

const ONBOARDED_PROFILE = {
  id: "p1",
  deviceToken: "device-token-abcdefghijklmnop",
  displayName: "Amara",
  birthDay: null,
  birthMonth: null,
  birthYear: null,
  ageBand: null,
  stateRegion: "",
  city: "",
  budgetBand: null,
  interestCategories: [],
  marketingConsent: false,
  onboarded: true,
  lastActiveAt: new Date().toISOString(),
};

function mockApi() {
  const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.includes("/api/assistant/voice-session")) {
      return new Response(JSON.stringify({ ok: true, recorded: true }), { status: 200 });
    }
    if (path.includes("/api/assistant/tts")) {
      // Voice replies are unavailable in tests: the call UI must cope.
      return new Response(JSON.stringify({ error: "no" }), { status: 501 });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { action?: string };
    if (body.action === "bootstrap") {
      return new Response(JSON.stringify({ profile: ONBOARDED_PROFILE }), { status: 200 });
    }
    return new Response(JSON.stringify({ reply: "Here you go." }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

interface SessionEventBody {
  sessionId: string;
  event: string;
  failureReason?: string;
  [key: string]: unknown;
}

function sessionEvents(fetchSpy: ReturnType<typeof mockApi>): SessionEventBody[] {
  return fetchSpy.mock.calls
    .filter(([url]) => String(url).includes("/api/assistant/voice-session"))
    .map(([, init]) => JSON.parse(String(init?.body ?? "{}")) as SessionEventBody);
}

const askStub = vi.fn(async () => "We deliver to Challenge in 1–2 days.");

beforeEach(() => {
  resetCallInvitation();
  releaseInvitationSlot();
  window.localStorage.clear();
  askStub.mockClear();
});

afterEach(() => {
  cleanup();
  resetCallInvitation();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("invitation lifecycle events", () => {
  it("records the invitation as offered exactly once", async () => {
    const fetchSpy = mockApi();
    render(<NezukoInvitationHost assistantName="NEZUKO" whatsappNumber="08079239097" />);

    await waitFor(() => expect(screen.getByLabelText(/answer the voice session/i)).toBeTruthy(), {
      timeout: 4000,
    });

    const offered = sessionEvents(fetchSpy).filter((body) => body.event === "offered");
    expect(offered).toHaveLength(1);
    expect(offered[0].sessionId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("records a decline when the customer presses Decline", async () => {
    const fetchSpy = mockApi();
    render(<NezukoCall assistantName="NEZUKO" autoInvite sessionId={SESSION_ID} onAsk={askStub} />);

    const declineButton = screen.getByLabelText(/decline the voice session/i);
    await act(async () => {
      declineButton.click();
    });

    const events = sessionEvents(fetchSpy);
    expect(events.filter((body) => body.event === "declined")).toHaveLength(1);
    expect(events.some((body) => body.event === "ignored")).toBe(false);
  });

  it("records an ignore — never a decline — when the customer says Not now", async () => {
    const fetchSpy = mockApi();
    render(<NezukoCall assistantName="NEZUKO" autoInvite sessionId={SESSION_ID} onAsk={askStub} />);

    const notNow = screen.getByText(/not now/i);
    await act(async () => {
      notNow.closest("button")?.click();
    });

    const events = sessionEvents(fetchSpy);
    expect(events.filter((body) => body.event === "ignored")).toHaveLength(1);
    expect(events.some((body) => body.event === "declined")).toBe(false);
  });

  it("records the answer only when the customer answers", async () => {
    const fetchSpy = mockApi();
    render(<NezukoCall assistantName="NEZUKO" autoInvite sessionId={SESSION_ID} onAsk={askStub} />);

    // Ringing alone must not claim an answer.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sessionEvents(fetchSpy).some((body) => body.event === "answered")).toBe(false);

    await act(async () => {
      screen.getByLabelText(/answer the voice session/i).click();
    });

    await waitFor(() => expect(sessionEvents(fetchSpy).some((body) => body.event === "answered")).toBe(true));
    const answered = sessionEvents(fetchSpy).find((body) => body.event === "answered");
    expect(answered?.sessionId).toBe(SESSION_ID);
  });

  it("records the end of a live session with no conversation content in the event", async () => {
    const fetchSpy = mockApi();
    const { container } = render(
      <NezukoCall assistantName="NEZUKO" autoInvite sessionId={SESSION_ID} onAsk={askStub} />,
    );

    await act(async () => {
      screen.getByLabelText(/answer the voice session/i).click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".nezuko-call-end")?.click();
    });

    await waitFor(() => expect(sessionEvents(fetchSpy).some((body) => body.event === "ended")).toBe(true));
    for (const body of sessionEvents(fetchSpy)) {
      expect(Object.keys(body)).not.toContain("message");
      expect(Object.keys(body)).not.toContain("content");
      expect(JSON.stringify(body)).not.toContain("Challenge");
    }
  });

  it("records a failure with its reason when the microphone is blocked", async () => {
    const getUserMedia = vi.fn(async () => {
      const error = new Error("blocked");
      error.name = "NotAllowedError";
      throw error;
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });
    const fetchSpy = mockApi();
    render(<NezukoCall assistantName="NEZUKO" autoInvite sessionId={SESSION_ID} onAsk={askStub} />);

    await act(async () => {
      screen.getByLabelText(/answer the voice session/i).click();
    });
    const speakButton = screen.getByText(/^speak$/i).closest("button");
    await act(async () => {
      speakButton?.click();
    });

    await waitFor(() => expect(sessionEvents(fetchSpy).some((body) => body.event === "failed")).toBe(true));
    const failed = sessionEvents(fetchSpy).find((body) => body.event === "failed");
    expect(failed?.failureReason).toBe("microphone-blocked");
  });

  it("suppresses duplicate terminal events from repeated clicks", async () => {
    const fetchSpy = mockApi();
    render(<NezukoCall assistantName="NEZUKO" autoInvite sessionId={SESSION_ID} onAsk={askStub} />);

    const declineButton = screen.getByLabelText(/decline the voice session/i);
    await act(async () => {
      declineButton.click();
      declineButton.click();
      declineButton.click();
    });

    expect(sessionEvents(fetchSpy).filter((body) => body.event === "declined")).toHaveLength(1);
  });
});

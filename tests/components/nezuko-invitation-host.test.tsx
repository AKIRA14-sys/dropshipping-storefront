import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  NezukoInvitationHost,
  ONBOARDED_EVENT,
  MANUAL_CALL_EVENT,
} from "@/components/assistant/NezukoInvitationHost";
import {
  decideInvitation,
  markCallDeclined,
  releaseInvitationSlot,
  resetCallInvitation,
  shouldOfferCall,
} from "@/lib/call-session";

/**
 * Regression tests for the reported failure: a customer completes onboarding,
 * the name saves, and nothing happens — because the invitation effect lived
 * inside NezukoPanel, which is only mounted while the widget is open.
 *
 * The host below is mounted exactly as the root layout mounts it: always on,
 * independent of the widget.
 */

const BASE_PROFILE = {
  id: "p1",
  deviceToken: "device-token-abcdefghijklmnop",
  displayName: "",
  birthDay: null,
  birthMonth: null,
  birthYear: null,
  ageBand: null,
  stateRegion: "",
  city: "",
  budgetBand: null,
  interestCategories: [],
  marketingConsent: false,
  onboarded: false,
  lastActiveAt: new Date().toISOString(),
};

function mockApi(profile: Partial<typeof BASE_PROFILE>) {
  const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.action === "bootstrap") {
      return new Response(JSON.stringify({ profile: { ...BASE_PROFILE, ...profile } }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ reply: "Here are three options." }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

const renderHost = () => render(<NezukoInvitationHost assistantName="NEZUKO" whatsappNumber="08079239097" />);

beforeEach(() => {
  resetCallInvitation();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  resetCallInvitation();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("automatic welcome invitation", () => {
  it("does nothing before onboarding is complete", async () => {
    mockApi({ displayName: "", onboarded: false });
    renderHost();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(screen.queryByText(/incoming voice session/i)).toBeNull();
  });

  it("shows the incoming-call screen when onboarding dispatches the event", async () => {
    mockApi({ displayName: "", onboarded: false });
    renderHost();

    act(() => {
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "Chidi" } }));
    });

    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy());
    // Identity and both actions must be present, and it must say what it is.
    expect(screen.getByRole("heading", { name: "NEZUKO" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /answer/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /decline/i })).toBeTruthy();
    expect(screen.getByText(/not a phone call|cannot ring your phone/i)).toBeTruthy();
  });

  it("invites even when the saved name is empty", async () => {
    // Regression: the host used to `return` when displayName was blank, so a
    // shopper whose name was rejected got no invitation and no explanation.
    mockApi({ displayName: "", onboarded: true });
    renderHost();
    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy(), {
      timeout: 3000,
    });
  });

  it("invites when onboarding dispatches an empty name", async () => {
    mockApi({ displayName: "", onboarded: false });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "" } }));
    });
    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy(), {
      timeout: 3000,
    });
  });

  it("invites a returning onboarded customer without any widget being opened", async () => {
    mockApi({ displayName: "Amaka", onboarded: true });
    renderHost();
    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy(), {
      timeout: 3000,
    });
  });

  it("records the invitation as shown, not as declined", async () => {
    mockApi({ displayName: "", onboarded: false });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "Chidi" } }));
    });
    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy());
    // Within this page load the latch holds.
    expect(decideInvitation().reason).toBe("already-offered-this-visit");

    // After a reload the latch clears, and what remains is the short
    // "recently shown" cooldown — never the seven-day decline cooldown.
    releaseInvitationSlot();
    const decision = decideInvitation();
    expect(decision.reason).toBe("recently-shown");
    expect(decision.reason).not.toBe("declined");
  });

  it("does not duplicate the invitation when the event fires twice", async () => {
    mockApi({ displayName: "", onboarded: false });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "Chidi" } }));
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "Chidi" } }));
    });
    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy());
    expect(screen.getAllByText(/incoming voice session/i)).toHaveLength(1);
  });

  it("respects a decline: no invitation while the cooldown runs", async () => {
    markCallDeclined();
    mockApi({ displayName: "Chidi", onboarded: true });
    renderHost();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
    });
    expect(screen.queryByText(/incoming voice session/i)).toBeNull();
  });

  it("declining from the screen records a real decline", async () => {
    mockApi({ displayName: "", onboarded: false });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "Chidi" } }));
    });
    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy());
    await act(async () => {
      screen.getByRole("button", { name: /decline/i }).click();
    });
    expect(shouldOfferCall()).toBe(false);
  });
});

describe("manual voice session", () => {
  it("opens when the panel's phone button asks for one", async () => {
    mockApi({ displayName: "Chidi", onboarded: true });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(MANUAL_CALL_EVENT, { detail: { displayName: "Chidi" } }));
    });
    // A manual call skips the ringing screen and connects immediately.
    expect(screen.queryByText(/incoming voice session/i)).toBeNull();
    expect(screen.getByRole("heading", { name: "NEZUKO" })).toBeTruthy();
  });

  it("greets the customer by their saved first name", async () => {
    mockApi({ displayName: "Chidi Okeke", onboarded: true });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(MANUAL_CALL_EVENT, { detail: { displayName: "Chidi Okeke" } }));
    });
    await waitFor(
      () => expect(screen.getByText(/Hello Chidi! Welcome to NEXTVO Store\. I'm NEZUKO/i)).toBeTruthy(),
      { timeout: 3000 },
    );
  });

  it("keeps text input available when the microphone is unavailable", async () => {
    // jsdom has no getUserMedia, which is the "no microphone" case.
    mockApi({ displayName: "Chidi", onboarded: true });
    renderHost();
    act(() => {
      window.dispatchEvent(new CustomEvent(MANUAL_CALL_EVENT, { detail: { displayName: "Chidi" } }));
    });
    expect(screen.getByPlaceholderText(/or type your question/i)).toBeTruthy();
  });
});

describe("TTS failure does not block the invitation", () => {
  it("still rings when the TTS endpoint is unreachable", async () => {
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/assistant/tts")) {
        throw new Error("network down");
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.action === "bootstrap") {
        return new Response(JSON.stringify({ profile: { ...BASE_PROFILE, onboarded: false } }), {
          status: 200,
        });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);
    renderHost();

    act(() => {
      window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: "Chidi" } }));
    });

    await waitFor(() => expect(screen.getByText(/incoming voice session/i)).toBeTruthy());
  });
});

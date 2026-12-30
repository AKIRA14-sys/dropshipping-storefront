import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SampleReviews, getSampleReviews } from "@/components/products/SampleReviews";
import { CameraSearchButton } from "@/components/camera/CameraSearch";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("sample reviews", () => {
  it("are hidden by default, so they never reach production customers", () => {
    const { container } = render(<SampleReviews productId="prod-1" />);
    expect(container.innerHTML).toBe("");
  });

  it("show a clear preview-only label when the flag is on", () => {
    vi.stubEnv("NEXT_PUBLIC_SHOW_SAMPLE_REVIEWS", "true");
    render(<SampleReviews productId="prod-1" />);
    expect(screen.getByText(/SAMPLE REVIEWS — preview only/)).not.toBeNull();
  });

  it("are deterministic per product", () => {
    expect(getSampleReviews("abc")).toEqual(getSampleReviews("abc"));
    expect(getSampleReviews("abc")).toHaveLength(5);
  });
});

describe("camera search menu", () => {
  it("opens the menu without asking for the camera", () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    render(<CameraSearchButton />);
    fireEvent.click(screen.getByRole("button", { name: "Search with camera" }));
    expect(screen.getByRole("button", { name: /scan product qr/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: /search with photo/i })).not.toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("requests the camera only after the shopper chooses QR and taps Open camera", async () => {
    const getUserMedia = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    render(<CameraSearchButton />);
    fireEvent.click(screen.getByRole("button", { name: "Search with camera" }));
    fireEvent.click(screen.getByRole("button", { name: /scan product qr/i }));
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open camera" }));
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Camera permission was not granted/)).not.toBeNull();
  });
});

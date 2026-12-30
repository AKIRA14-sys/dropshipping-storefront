import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ShareProductButton } from "@/components/products/ShareProductButton";

const qrMock = vi.hoisted(() => ({
  toString: vi.fn(),
}));

vi.mock("qrcode", () => ({
  toString: (text: string, options: unknown) => qrMock.toString(text, options),
  default: {
    toString: (text: string, options: unknown) => qrMock.toString(text, options),
  },
}));

beforeEach(() => {
  qrMock.toString.mockReset();
  qrMock.toString.mockResolvedValue('<svg data-testid="product-qr"></svg>');
});

afterEach(cleanup);

describe("ShareProductButton QR (Phase 13)", () => {
  it("encodes the public product URL and nothing else", async () => {
    render(<ShareProductButton productName="Camera Pro" slug="camera-pro" />);
    fireEvent.click(screen.getByRole("button", { name: /^share$/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /qr code/i }));
    expect(qrMock.toString).toHaveBeenCalledTimes(1);
    const [payload, options] = qrMock.toString.mock.calls[0] as [string, { type: string }];
    expect(payload).toContain("/products/camera-pro");
    expect(payload).not.toContain("camera-pro-secret");
    expect(options.type).toBe("svg");
    // the rendered QR is announced accessibly
    expect(await screen.findByRole("img", { name: /qr code for camera pro/i })).not.toBeNull();
  });

  it("keeps the existing share actions working", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<ShareProductButton productName="Camera Pro" slug="camera-pro" />);
    fireEvent.click(screen.getByRole("button", { name: /^share$/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /copy link/i }));
    expect(await screen.findByText(/copied/i)).not.toBeNull();
    expect(qrMock.toString).not.toHaveBeenCalled();
  });
});

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderSearch } from "@/components/layout/HeaderSearch";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: pushMock,
  }),
}));

beforeEach(() => {
  pushMock.mockReset();
  window.localStorage.setItem(
    "storefront.recent-searches.v1",
    JSON.stringify(["wireless charger", "gaming headset"]),
  );
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("HeaderSearch combobox accessibility", () => {
  it("supports ArrowDown, Enter selection, and Escape dismissal on suggestions", () => {
    render(<HeaderSearch />);
    const input = screen.getByRole("combobox", { name: /search products/i });

    fireEvent.focus(input);
    expect(screen.getByRole("listbox", { name: "Search suggestions" })).toBeTruthy();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.submit(input.closest("form")!);
    expect(pushMock).toHaveBeenCalledWith("/search?q=wireless%20charger");

    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

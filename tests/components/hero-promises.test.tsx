import { describe, expect, it, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Hero } from "@/components/home/Hero";
import { DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import type { StoreSettings } from "@/types/store-settings";

function renderHero(overrides: Partial<StoreSettings> = {}) {
  return render(
    <Hero
      products={[]}
      categories={[]}
      catalogState="empty"
      spotlightLabel="SHOWCASE"
      settings={{ ...DEFAULT_STORE_SETTINGS, ...overrides }}
    />,
  );
}

describe("Hero store-info accuracy (Phase 5)", () => {
  afterEach(cleanup);

  it("renders the configured return window instead of a hardcoded one", () => {
    renderHero({ returnWindowDaysMin: 7, returnWindowDaysMax: 14 });
    expect(screen.getByText(/7–14 Days Easy Return/)).not.toBeNull();
    expect(screen.queryByText(/3–5 Days/)).toBeNull();
  });

  it("does not promise Pay on Delivery when it is disabled", () => {
    renderHero({ podEnabled: false });
    expect(screen.queryByText(/pay on delivery/i)).toBeNull();
  });

  it("shows the configured Pay on Delivery coverage", () => {
    renderHero({ podEnabled: true, podCoverage: "nationwide" });
    expect(screen.getByText(/nationwide pod/i)).not.toBeNull();
  });

  it("renders delivery promises from configured notes, not hardcoded times", () => {
    renderHero({
      ibadanSameDayNote: "Same-day Ibadan delivery for orders before 4 PM.",
      outsideIbadanDeliveryNote: "5–7 days outside Ibadan.",
    });
    expect(screen.getByText(/orders before 4 PM/i)).not.toBeNull();
    expect(screen.getByText(/5–7 days outside Ibadan/i)).not.toBeNull();
    expect(screen.queryByText(/before 12pm/i)).toBeNull();
    expect(screen.queryByText(/2–3 days/i)).toBeNull();
  });

  it("never enumerates payment methods the store has not confirmed", () => {
    renderHero();
    expect(screen.queryByText(/ussd/i)).toBeNull();
  });
});

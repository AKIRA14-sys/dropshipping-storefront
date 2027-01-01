import { describe, expect, it } from "vitest";
import {
  ageFromBirthday,
  budgetMatches,
  birthdayCreditWindow,
  containsSupplierName,
  daysUntilBirthday,
  extractNairaAmounts,
  isBirthdayWindow,
  isCreditUsable,
  isValidBirthday,
  isValidBirthYear,
} from "@/lib/ai-assistant";
import { sanitizeProfilePatch, settingsFromStore } from "@/lib/ai-profile";
import { DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";

describe("NEZUKO birthday handling", () => {
  it("accepts only real calendar dates, including 29 February", () => {
    expect(isValidBirthday(29, 2)).toBe(true);
    expect(isValidBirthday(31, 4)).toBe(false);
    expect(isValidBirthday(null, 4)).toBe(false);
    expect(isValidBirthday(0, 4)).toBe(false);
    expect(isValidBirthday(15, 13)).toBe(false);
  });

  it("treats the birth year as optional but bounded", () => {
    expect(isValidBirthYear(null)).toBe(true);
    expect(isValidBirthYear(1995)).toBe(true);
    expect(isValidBirthYear(1899)).toBe(false);
  });

  it("derives age only when the year is known", () => {
    expect(ageFromBirthday(null, 5, 20)).toBeNull();
    expect(ageFromBirthday(2000, 5, 20, new Date(2026, 4, 21))).toBe(26);
    expect(ageFromBirthday(2000, 5, 20, new Date(2026, 4, 19))).toBe(25);
  });

  it("counts down to the next birthday and opens the ±window", () => {
    expect(daysUntilBirthday(6, 1, new Date(2026, 4, 30))).toBe(2);
    expect(daysUntilBirthday(12, 25, new Date(2026, 11, 25))).toBe(0);
    expect(isBirthdayWindow(6, 1, 3, new Date(2026, 4, 30))).toBe(true);
    expect(isBirthdayWindow(6, 1, 3, new Date(2026, 7, 1))).toBe(false);
    // The window stays open shortly after the date itself.
    expect(isBirthdayWindow(6, 1, 3, new Date(2026, 5, 2))).toBe(true);
    expect(isBirthdayWindow(6, 1, 3, new Date(2026, 5, 20))).toBe(false);
  });

  it("builds a seven-day credit window around the birthday", () => {
    // Pin the reference date: the window belongs to the year of `today`, so the test must not depend on the clock.
    const window = birthdayCreditWindow(10, 15, new Date(2026, 8, 1));
    expect(window.validFrom).toBe("2026-10-12");
    expect(window.validUntil).toBe("2026-10-18");
  });

  it("only allows a credit inside its dates, unredeemed, above the minimum", () => {
    const credit = {
      validFrom: "2026-12-10",
      validUntil: "2026-12-16",
      redeemed: false,
      minOrderNgn: 10000,
    };
    expect(isCreditUsable(credit, 15000, new Date(2026, 11, 12))).toBe(true);
    expect(isCreditUsable(credit, 9999, new Date(2026, 11, 12))).toBe(false);
    expect(isCreditUsable(credit, 15000, new Date(2026, 11, 20))).toBe(false);
    expect(isCreditUsable({ ...credit, redeemed: true }, 15000, new Date(2026, 11, 12))).toBe(false);
  });
});

describe("NEZUKO guard rails", () => {
  it("extracts every Naira figure so prices can be verified", () => {
    expect(extractNairaAmounts("It is ₦24,500, delivery ₦1,500 and free is ₦0")).toEqual([24500, 1500, 0]);
  });

  it("flags supplier names so they never reach a customer", () => {
    expect(containsSupplierName("we ship from AliExpress")).toBe(true);
    expect(containsSupplierName("Every item is checked in Ibadan")).toBe(false);
  });

  it("matches the customer budget band against real prices", () => {
    expect(budgetMatches("under_10k", 8000)).toBe(true);
    expect(budgetMatches("under_10k", 12000)).toBe(false);
    expect(budgetMatches("30k_60k", 45000)).toBe(true);
    expect(budgetMatches(null, 45000)).toBe(true);
  });
});

describe("NEZUKO profile storage and settings", () => {
  it("ignores unknown or malicious profile fields", () => {
    const patch = sanitizeProfilePatch({
      displayName: "  Tunde   A  ",
      birthDay: 14,
      birthMonth: 3,
      birthYear: 1996,
      budgetBand: "hacked",
      interestCategories: ["gaming", 42, "gaming"],
      marketingConsent: true,
      role: "admin",
    });
    expect(patch.display_name).toBe("Tunde A");
    expect(patch.birth_day).toBe(14);
    expect(patch.birth_month).toBe(3);
    expect(patch.budget_band).toBeUndefined();
    expect(patch.interest_categories).toEqual(["gaming", "gaming"]);
    expect(patch.marketing_consent).toBe(true);
    expect(patch).not.toHaveProperty("role");
  });

  it("falls back to safe defaults when the AI settings row is missing", () => {
    const settings = settingsFromStore(DEFAULT_STORE_SETTINGS, null);
    expect(settings.assistantName).toBe("NEZUKO");
    expect(settings.birthdayDiscountNgn).toBe(1000);
    expect(settings.birthdayMinOrderNgn).toBe(10000);
    expect(settings.birthdayWindowDays).toBe(7);
  });

  it("reads live settings and honours the switch", () => {
    const settings = settingsFromStore(DEFAULT_STORE_SETTINGS, {
      ai_assistant_enabled: false,
      ai_assistant_name: "NEZUKO",
      ai_birthday_discount_ngn: 1000,
    });
    expect(settings.enabled).toBe(false);
    expect(settings.assistantName).toBe("NEZUKO");
  });
});

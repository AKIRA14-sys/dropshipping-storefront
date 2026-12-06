import type { AiBudgetBand, AiCredit } from "@/types/ai-assistant";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function isValidBirthday(day: number | null, month: number | null): boolean {
  if (day === null || month === null) return false;
  if (!Number.isInteger(day) || !Number.isInteger(month)) return false;
  if (month < 1 || month > 12) return false;
  // Use a leap year so 29 February stays valid.
  const daysInMonth = new Date(2024, month, 0).getDate();
  return day >= 1 && day <= daysInMonth;
}

export function isValidBirthYear(year: number | null): boolean {
  if (year === null) return true;
  return Number.isInteger(year) && year >= 1940 && year <= new Date().getFullYear();
}

export function formatBirthday(day: number | null, month: number | null): string {
  if (!isValidBirthday(day, month)) return "";
  return `${day} ${MONTHS[(month as number) - 1]}`;
}

/** Whole years between the given date of birth and `today`. Null when the year is unknown. */
export function ageFromBirthday(
  year: number | null,
  month: number | null,
  day: number | null,
  today = new Date(),
): number | null {
  if (year === null || month === null || day === null) return null;
  if (!isValidBirthday(day, month)) return null;
  let age = today.getFullYear() - year;
  const monthDiff = today.getMonth() + 1 - month;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < day)) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

/**
 * Days until the next birthday. 0 means today.
 * Handles 29 February birthdays in non-leap years by falling back to 1 March.
 */
export function daysUntilBirthday(month: number, day: number, today = new Date()): number {
  if (!isValidBirthday(day, month)) return Number.POSITIVE_INFINITY;
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const next = new Date(today.getFullYear(), month - 1, day);
  if (next.getMonth() !== month - 1) next.setTime(new Date(today.getFullYear(), 2, 1).getTime());
  if (next < startOfToday) {
    const following = new Date(today.getFullYear() + 1, month - 1, day);
    if (following.getMonth() !== month - 1) {
      following.setTime(new Date(today.getFullYear() + 1, 2, 1).getTime());
    }
    return Math.round((following.getTime() - startOfToday.getTime()) / 86_400_000);
  }
  return Math.round((next.getTime() - startOfToday.getTime()) / 86_400_000);
}

export function isBirthdayWindow(
  month: number | null,
  day: number | null,
  windowDays: number,
  today = new Date(),
): boolean {
  if (month === null || day === null) return false;
  const ahead = daysUntilBirthday(month, day, today);
  if (ahead <= Math.max(0, windowDays)) return true;
  // The window also covers the days just after the birthday.
  const justPassed = daysUntilBirthday(month, day, new Date(today.getTime() + 366 * 86_400_000));
  return ahead === Number.POSITIVE_INFINITY ? false : 366 - justPassed <= Math.max(0, windowDays);
}

export interface BirthdayWindow {
  validFrom: string;
  validUntil: string;
}

/** Calendar window in which a birthday credit may be used. */
export function birthdayCreditWindow(month: number, day: number, today = new Date()): BirthdayWindow {
  const pad = (value: number) => String(value).padStart(2, "0");
  const iso = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

  const thisYear = new Date(today.getFullYear(), month - 1, day);
  const from = new Date(thisYear.getTime() - 3 * 86_400_000);
  const until = new Date(thisYear.getTime() + 3 * 86_400_000);
  return { validFrom: iso(from), validUntil: iso(until) };
}

export function isCreditUsable(
  credit: Pick<AiCredit, "validFrom" | "validUntil" | "redeemed" | "minOrderNgn">,
  subtotalNgn: number,
  today = new Date(),
): boolean {
  if (credit.redeemed) return false;
  if (subtotalNgn < credit.minOrderNgn) return false;
  const pad = (value: number) => String(value).padStart(2, "0");
  const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return todayKey >= credit.validFrom && todayKey <= credit.validUntil;
}

export function budgetMatches(band: AiBudgetBand | null, priceNgn: number): boolean {
  if (!band || band === "any") return true;
  if (band === "under_10k") return priceNgn < 10000;
  if (band === "10k_30k") return priceNgn >= 10000 && priceNgn <= 30000;
  if (band === "30k_60k") return priceNgn > 30000 && priceNgn <= 60000;
  return priceNgn > 60000;
}

export function naira(value: number): string {
  return `₦${Math.round(value).toLocaleString("en-NG")}`;
}

/** Names the person used in chat, and the store must never echo back verbatim. */
const BLOCKED_TERMS = /(?:aliexpress|cj\s*dropshipping|oberlo|dsers|alibaba|1688|jumia|konga)/i;

export function containsSupplierName(text: string): boolean {
  return BLOCKED_TERMS.test(text);
}

/**
 * Extract the Naira amounts mentioned in a reply so the server can verify them
 * against real prices before the message is shown.
 */
export function extractNairaAmounts(text: string): number[] {
  const matches = text.matchAll(/₦\s?([\d,]+(?:\.\d{1,2})?)/g);
  const amounts: number[] = [];
  for (const match of matches) {
    const value = Number(match[1].replace(/,/g, ""));
    if (Number.isFinite(value)) amounts.push(value);
  }
  return amounts;
}

export const SAFE_PRICE_FALLBACK =
  "I don't want to give you a wrong figure — let me confirm that price with Akira on WhatsApp right away.";

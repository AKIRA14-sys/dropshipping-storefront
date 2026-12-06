"use client";

import { useMemo, useState } from "react";
import { Cake, Check, MapPin, Sparkles } from "lucide-react";
import { AI_AGE_BANDS, AI_BUDGET_BANDS, type AiAgeBand, type AiBudgetBand } from "@/types/ai-assistant";
import { isValidBirthday } from "@/lib/ai-assistant";
import { NIGERIA_STATES } from "@/lib/shipping";

export interface OnboardingValues {
  displayName: string;
  birthDay: number | null;
  birthMonth: number | null;
  birthYear: number | null;
  ageBand: AiAgeBand | null;
  stateRegion: string;
  budgetBand: AiBudgetBand | null;
  interestCategories: string[];
  marketingConsent: boolean;
}

export const EMPTY_ONBOARDING: OnboardingValues = {
  displayName: "",
  birthDay: null,
  birthMonth: null,
  birthYear: null,
  ageBand: null,
  stateRegion: "",
  budgetBand: null,
  interestCategories: [],
  marketingConsent: false,
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Props {
  assistantName: string;
  collectBirthday: boolean;
  birthYearRequired: boolean;
  categories: { slug: string; name: string }[];
  initial: OnboardingValues;
  busy: boolean;
  onComplete: (values: OnboardingValues) => void;
  onSkip: () => void;
}

export function NezukoOnboarding({
  assistantName,
  collectBirthday,
  birthYearRequired,
  categories,
  initial,
  busy,
  onComplete,
  onSkip,
}: Props) {
  const [step, setStep] = useState(initial.displayName ? 1 : 0);
  const [values, setValues] = useState<OnboardingValues>(initial);
  const [day, setDay] = useState(initial.birthDay ? String(initial.birthDay) : "");
  const [month, setMonth] = useState(initial.birthMonth ? String(initial.birthMonth) : "");
  const [year, setYear] = useState(initial.birthYear ? String(initial.birthYear) : "");
  const [error, setError] = useState("");

  const steps = useMemo(
    () =>
      collectBirthday
        ? (["name", "birthday", "interest", "location"] as const)
        : (["name", "interest", "location"] as const),
    [collectBirthday],
  );
  const current = steps[Math.min(step, steps.length - 1)];

  function toggleCategory(slug: string) {
    setValues((prev) => ({
      ...prev,
      interestCategories: prev.interestCategories.includes(slug)
        ? prev.interestCategories.filter((item) => item !== slug)
        : [...prev.interestCategories, slug].slice(0, 8),
    }));
  }

  function next() {
    setError("");
    if (current === "birthday") {
      const parsedDay = day ? Number(day) : null;
      const parsedMonth = month ? Number(month) : null;
      const parsedYear = year ? Number(year) : null;
      if ((parsedDay || parsedMonth) && !isValidBirthday(parsedDay, parsedMonth)) {
        setError("Please pick a valid day and month.");
        return;
      }
      if (birthYearRequired && !parsedYear) {
        setError("Please add your birth year.");
        return;
      }
      setValues((prev) => ({
        ...prev,
        birthDay: parsedDay,
        birthMonth: parsedMonth,
        birthYear: parsedYear,
      }));
    }
    setStep((prev) => Math.min(prev + 1, steps.length - 1));
  }

  function finish() {
    onComplete({
      ...values,
      birthDay: day ? Number(day) : values.birthDay,
      birthMonth: month ? Number(month) : values.birthMonth,
      birthYear: year ? Number(year) : values.birthYear,
    });
  }

  const isLast = step >= steps.length - 1;

  return (
    <div className="nezuko-onboarding">
      <div className="nezuko-onboarding-head">
        <span className="nezuko-step-pill">
          Step {step + 1} of {steps.length}
        </span>
        <button type="button" className="nezuko-text-btn" onClick={onSkip} disabled={busy}>
          Skip
        </button>
      </div>

      {current === "name" && (
        <div className="nezuko-step">
          <Sparkles size={20} aria-hidden="true" />
          <h4>Before we start — what should I call you?</h4>
          <input
            className="nezuko-input"
            value={values.displayName}
            onChange={(event) =>
              setValues((prev) => ({ ...prev, displayName: event.target.value.slice(0, 40) }))
            }
            placeholder="Your first name"
            autoComplete="given-name"
            maxLength={40}
          />
          <p className="nezuko-hint">
            That&apos;s all I need to greet you properly. You can change it anytime.
          </p>
        </div>
      )}

      {current === "birthday" && (
        <div className="nezuko-step">
          <Cake size={20} aria-hidden="true" />
          <h4>When&apos;s your birthday? I&apos;ll remember it 🎂</h4>
          <div className="nezuko-date-row">
            <select
              className="nezuko-input"
              value={day}
              onChange={(event) => setDay(event.target.value)}
              aria-label="Birth day"
            >
              <option value="">Day</option>
              {Array.from({ length: 31 }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <select
              className="nezuko-input"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              aria-label="Birth month"
            >
              <option value="">Month</option>
              {MONTHS.map((label, index) => (
                <option key={label} value={index + 1}>
                  {label}
                </option>
              ))}
            </select>
            <select
              className="nezuko-input"
              value={year}
              onChange={(event) => setYear(event.target.value)}
              aria-label="Birth year"
            >
              <option value="">Year</option>
              {Array.from({ length: 60 }, (_, index) => new Date().getFullYear() - index).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <p className="nezuko-hint">
            Year is optional — I only use it to suggest age-appropriate products. I&apos;ll never post it
            anywhere.
          </p>
        </div>
      )}

      {current === "interest" && (
        <div className="nezuko-step">
          <h4>What do you usually shop for?</h4>
          <div className="nezuko-chip-row">
            {categories.slice(0, 10).map((category) => {
              const active = values.interestCategories.includes(category.slug);
              return (
                <button
                  key={category.slug}
                  type="button"
                  className={`nezuko-chip${active ? " is-active" : ""}`}
                  onClick={() => toggleCategory(category.slug)}
                  aria-pressed={active}
                >
                  {active && <Check size={13} aria-hidden="true" />} {category.name}
                </button>
              );
            })}
          </div>
          <p className="nezuko-hint">Pick as many as you like. You can change this later.</p>
          <div className="nezuko-chip-row">
            {AI_BUDGET_BANDS.map((band) => (
              <button
                key={band.value}
                type="button"
                className={`nezuko-chip${values.budgetBand === band.value ? " is-active" : ""}`}
                onClick={() => setValues((prev) => ({ ...prev, budgetBand: band.value }))}
                aria-pressed={values.budgetBand === band.value}
              >
                {band.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {current === "location" && (
        <div className="nezuko-step">
          <MapPin size={20} aria-hidden="true" />
          <h4>Which state are you in?</h4>
          <select
            className="nezuko-input"
            value={values.stateRegion}
            onChange={(event) => setValues((prev) => ({ ...prev, stateRegion: event.target.value }))}
          >
            <option value="">Select state</option>
            {NIGERIA_STATES.map((state) => (
              <option key={state} value={state}>
                {state}
              </option>
            ))}
          </select>
          <p className="nezuko-hint">
            So I can tell you the correct delivery fee and if Pay on Delivery works there.
          </p>

          <label className="nezuko-consent">
            <input
              type="checkbox"
              checked={values.marketingConsent}
              onChange={(event) => setValues((prev) => ({ ...prev, marketingConsent: event.target.checked }))}
            />
            <span>
              Yes, send me an occasional message here in the chat — birthdays, new stock in what I like. At
              most two a week, and I can stop it anytime.
            </span>
          </label>

          {AI_AGE_BANDS.length > 0 && !values.ageBand && (
            <div className="nezuko-chip-row">
              <span className="nezuko-hint">Age band (optional):</span>
              {AI_AGE_BANDS.map((band) => (
                <button
                  key={band.value}
                  type="button"
                  className={`nezuko-chip${values.ageBand === band.value ? " is-active" : ""}`}
                  onClick={() => setValues((prev) => ({ ...prev, ageBand: band.value }))}
                  aria-pressed={values.ageBand === band.value}
                >
                  {band.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {error && <p className="nezuko-error">{error}</p>}

      <div className="nezuko-onboarding-actions">
        {step > 0 && (
          <button
            type="button"
            className="nezuko-btn ghost"
            onClick={() => setStep((prev) => prev - 1)}
            disabled={busy}
          >
            Back
          </button>
        )}
        <button
          type="button"
          className="nezuko-btn"
          disabled={busy}
          onClick={() => (isLast ? finish() : next())}
        >
          {busy ? "Saving…" : isLast ? `Meet ${assistantName}` : "Continue"}
        </button>
      </div>
    </div>
  );
}

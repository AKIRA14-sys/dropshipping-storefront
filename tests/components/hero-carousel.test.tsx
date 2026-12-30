import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HERO_AUTOPLAY_MS, HeroCarousel, type HeroSlide } from "@/components/home/HeroCarousel";

const slides: HeroSlide[] = [
  {
    id: "a",
    eyebrow: "ONE",
    title: "First headline",
    body: "First body",
    primary: { label: "Go A", href: "/a" },
  },
  {
    id: "b",
    eyebrow: "TWO",
    title: "Second headline",
    body: "Second body",
    primary: { label: "Go B", href: "/b" },
  },
  {
    id: "c",
    eyebrow: "THREE",
    title: "Third headline",
    body: "Third body",
    primary: { label: "Go C", href: "/c" },
  },
];

let reduceMotion = false;
const scrollTo = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  reduceMotion = false;
  scrollTo.mockClear();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: scrollTo, configurable: true });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("reduce") ? reduceMotion : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function activeDot() {
  return screen
    .getAllByRole("button", { name: /show slide/i })
    .findIndex((el) => el.getAttribute("aria-current") === "true");
}

describe("hero carousel", () => {
  it("renders every slide with one page heading and a dot per slide", () => {
    render(<HeroCarousel slides={slides} headingId="hero-h" />);
    expect(screen.getByRole("heading", { level: 1, name: "First headline" }).id).toBe("hero-h");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Second headline",
      "Third headline",
    ]);
    expect(screen.getAllByRole("button", { name: /show slide/i })).toHaveLength(3);
    expect(activeDot()).toBe(0);
  });

  it("advances automatically every few seconds and loops", () => {
    render(<HeroCarousel slides={slides} headingId="hero-h" />);
    act(() => vi.advanceTimersByTime(HERO_AUTOPLAY_MS));
    expect(activeDot()).toBe(1);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: "smooth" }));
    act(() => vi.advanceTimersByTime(HERO_AUTOPLAY_MS));
    expect(activeDot()).toBe(2);
    act(() => vi.advanceTimersByTime(HERO_AUTOPLAY_MS));
    expect(activeDot()).toBe(0);
  });

  it("pauses while the shopper hovers and resumes after they leave", () => {
    render(<HeroCarousel slides={slides} headingId="hero-h" />);
    const region = document.querySelector(".hero-carousel") as HTMLElement;
    fireEvent.mouseEnter(region);
    act(() => vi.advanceTimersByTime(HERO_AUTOPLAY_MS * 3));
    expect(activeDot()).toBe(0);
    fireEvent.mouseLeave(region);
    act(() => vi.advanceTimersByTime(HERO_AUTOPLAY_MS));
    expect(activeDot()).toBe(1);
  });

  it("does not autoplay when the device asks for reduced motion", () => {
    reduceMotion = true;
    render(<HeroCarousel slides={slides} headingId="hero-h" />);
    act(() => vi.advanceTimersByTime(HERO_AUTOPLAY_MS * 3));
    expect(activeDot()).toBe(0);
  });

  it("moves to the chosen slide when a dot is pressed", () => {
    render(<HeroCarousel slides={slides} headingId="hero-h" />);
    fireEvent.click(screen.getByRole("button", { name: "Show slide 3" }));
    expect(activeDot()).toBe(2);
    expect(scrollTo).toHaveBeenCalled();
  });
});

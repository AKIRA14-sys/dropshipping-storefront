"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";

/**
 * Mobile hero: an auto-advancing, swipeable set of slides built from the same copy the
 * desktop hero uses. Desktop keeps the bento layout; CSS shows one or the other.
 *
 * Autoplay moves every 5 seconds and loops. It pauses while the shopper touches, hovers
 * or focuses the carousel, and it does not run when the device asks for reduced motion.
 */

export interface HeroSlide {
  id: string;
  eyebrow: string;
  /** First slide is the page heading; others are visually headings only. */
  title: string;
  body: string;
  primary: { label: string; href: string };
  secondary?: { label: string; href: string };
}

export const HERO_AUTOPLAY_MS = 5000;

export function HeroCarousel({ slides, headingId }: { slides: HeroSlide[]; headingId: string }) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = slides.length;

  const reduceMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function goTo(next: number) {
    const track = trackRef.current;
    const target = ((next % count) + count) % count;
    setIndex(target);
    if (track && typeof track.scrollTo === "function") {
      track.scrollTo({ left: target * track.clientWidth, behavior: reduceMotion ? "auto" : "smooth" });
    }
  }

  // Autoplay: after each slide change, wait, then move on. Pausing or reduced motion stops it.
  useEffect(() => {
    if (paused || reduceMotion || count < 2) return;
    const timer = window.setTimeout(() => goTo(index + 1), HERO_AUTOPLAY_MS);
    return () => window.clearTimeout(timer);
    // goTo reads only stable values; index, pause and motion preference drive the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, paused, reduceMotion, count]);

  // Keep the dots in step when the shopper swipes.
  function onScroll() {
    const track = trackRef.current;
    if (!track || !track.clientWidth) return;
    const next = Math.round(track.scrollLeft / track.clientWidth);
    if (next !== index && next >= 0 && next < count) setIndex(next);
  }

  return (
    <section
      className="hero-carousel"
      aria-labelledby={headingId}
      aria-roledescription="carousel"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={() => setPaused(true)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="hero-carousel-track" ref={trackRef} onScroll={onScroll}>
        {slides.map((slide, i) => (
          <article
            key={slide.id}
            className="hero-carousel-slide"
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${count}`}
          >
            <span className="retail-badge-pill">{slide.eyebrow}</span>
            {i === 0 ? (
              <h1 id={headingId}>{slide.title}</h1>
            ) : (
              <h2 className="hero-carousel-title">{slide.title}</h2>
            )}
            <p>{slide.body}</p>
            <div className="hero-carousel-actions">
              <Link href={slide.primary.href} className="button button-dark">
                {slide.primary.label} <ArrowRight size={16} aria-hidden="true" />
              </Link>
              {slide.secondary && (
                <Link href={slide.secondary.href} className="button button-outline">
                  {slide.secondary.label}
                </Link>
              )}
            </div>
          </article>
        ))}
      </div>
      <div className="hero-carousel-dots" role="group" aria-label="Choose a slide">
        {slides.map((slide, i) => (
          <button
            key={slide.id}
            type="button"
            className={`hero-carousel-dot ${i === index ? "is-active" : ""}`}
            aria-label={`Show slide ${i + 1}`}
            aria-current={i === index ? "true" : undefined}
            onClick={() => goTo(i)}
          />
        ))}
      </div>
    </section>
  );
}

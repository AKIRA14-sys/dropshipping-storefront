"use client";

import { useState } from "react";
import { Star } from "lucide-react";

/**
 * Sample reviews for preview and staging only.
 *
 * They are hidden unless NEXT_PUBLIC_SHOW_SAMPLE_REVIEWS is "true", which must NOT be set
 * in production: these are invented, not customer feedback. The copy says so on every
 * render. A form on this block only adds to the page in memory; nothing is saved.
 */

const SAMPLE_TEXTS = [
  { name: "Chioma A.", rating: 5, text: "Quality is solid. Delivery was faster than I expected." },
  { name: "Tunde B.", rating: 5, text: "Exactly as described. Packaging was careful." },
  { name: "Fatima K.", rating: 4, text: "Good product. Support replied quickly on WhatsApp." },
  { name: "Emeka O.", rating: 5, text: "Worth the price. Would order again." },
  { name: "Ada N.", rating: 4, text: "Nice finish. Shipping to Abuja took 4 days." },
  { name: "Ibrahim S.", rating: 5, text: "Fast delivery and item works perfectly." },
];

export interface SampleReview {
  id: string;
  name: string;
  rating: number;
  text: string;
  date: string;
}

export function sampleReviewsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_SHOW_SAMPLE_REVIEWS === "true";
}

/** Deterministic per product, so the same product always shows the same sample set. */
export function getSampleReviews(productId: string, count = 5): SampleReview[] {
  let hash = 0;
  for (let i = 0; i < productId.length; i++) hash = (hash + productId.charCodeAt(i) * (i + 1)) % 997;
  const start = hash % SAMPLE_TEXTS.length;
  const reviews: SampleReview[] = [];
  for (let i = 0; i < count; i++) {
    const base = SAMPLE_TEXTS[(start + i) % SAMPLE_TEXTS.length];
    reviews.push({
      id: `${productId}-sample-${i}`,
      ...base,
      date: new Date(Date.UTC(2026, 0, 1) + (i + 1) * 3 * 86400000).toISOString().slice(0, 10),
    });
  }
  return reviews;
}

function Stars({ value }: { value: number }) {
  return (
    <span className="sample-stars" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} size={13} fill={n <= value ? "currentColor" : "none"} aria-hidden="true" />
      ))}
    </span>
  );
}

export function SampleReviews({ productId }: { productId: string }) {
  const [extra, setExtra] = useState<SampleReview[]>([]);
  const [name, setName] = useState("");
  const [rating, setRating] = useState(5);
  const [text, setText] = useState("");

  if (!sampleReviewsEnabled()) return null;

  const reviews = [...getSampleReviews(productId), ...extra];
  const average = reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length;

  function add(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || !text.trim()) return;
    setExtra((list) => [
      {
        id: `local-${list.length}-${Date.now()}`,
        name: name.trim(),
        rating,
        text: text.trim(),
        date: "Just now",
      },
      ...list,
    ]);
    setName("");
    setText("");
    setRating(5);
  }

  return (
    <section className="sample-reviews" aria-labelledby="sample-reviews-heading">
      <p className="sample-reviews-banner" role="note">
        SAMPLE REVIEWS — preview only. These are not real customer reviews.
      </p>
      <h2 id="sample-reviews-heading">
        Reviews{" "}
        <span className="sample-reviews-avg">
          {average.toFixed(1)} · {reviews.length} reviews
        </span>
      </h2>
      <ul className="sample-review-list">
        {reviews.map((review) => (
          <li key={review.id}>
            <div className="sample-review-top">
              <strong>{review.name}</strong>
              <Stars value={review.rating} />
              <span className="sample-review-date">{review.date}</span>
            </div>
            <p>{review.text}</p>
          </li>
        ))}
      </ul>
      <form className="sample-review-form" onSubmit={add}>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name"
          aria-label="Your name"
          maxLength={60}
        />
        <select value={rating} onChange={(e) => setRating(Number(e.target.value))} aria-label="Stars">
          {[5, 4, 3, 2, 1].map((n) => (
            <option key={n} value={n}>
              {n} stars
            </option>
          ))}
        </select>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Your review"
          aria-label="Your review"
          maxLength={500}
        />
        <button type="submit" className="button button-outline">
          Add to this preview (not saved)
        </button>
      </form>
    </section>
  );
}

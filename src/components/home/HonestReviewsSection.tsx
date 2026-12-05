import { Star, UserRound } from "lucide-react";
import type { PromoRuntimeState, StoreReview } from "@/types/store-settings";

export function HonestReviewsSection({
  reviews,
  promo,
  compact = false,
}: {
  reviews: StoreReview[];
  promo: PromoRuntimeState;
  compact?: boolean;
}) {
  const displayReviews = reviews.slice(0, 5);

  return (
    <section
      className={`section-wrap honest-reviews-section ${compact ? "is-compact" : ""}`}
      aria-labelledby="honest-reviews-heading"
    >
      <div className="honest-reviews-shell">
        <div className="honest-reviews-head">
          <div>
            <span className="eyebrow">REAL BUYER FEEDBACK · ZERO FAKE REVIEWS</span>
            <h2 id="honest-reviews-heading">Customer reviews</h2>
          </div>
          <p className="honest-reviews-note">
            {promo.active
              ? `Be among our first ${promo.limit} customers and get free delivery inside Ibadan${promo.giftLabel ? ` + ${promo.giftLabel.toLowerCase()}` : ""}.`
              : "Every review card below comes directly from verified NEXTVO buyers."}
          </p>
        </div>

        <div className="honest-reviews-grid">
          {displayReviews.map((review) => (
            <article
              key={review.id}
              className={`honest-review-card ${review.isPlaceholder ? "is-placeholder" : ""}`}
            >
              <div className="honest-review-top">
                <div className="honest-review-avatar" aria-hidden="true">
                  {review.customerPhotoUrl ? (
                    <img src={review.customerPhotoUrl} alt={review.customerName} />
                  ) : (
                    <span>
                      <UserRound size={18} />
                    </span>
                  )}
                </div>
                <div className="honest-review-author">
                  <strong>{review.isPlaceholder ? "[Customer Name]" : review.customerName}</strong>
                  <small>
                    {review.isPlaceholder
                      ? "[Customer Picture]"
                      : `${review.customerLocation}${review.verifiedPurchase ? " · Verified Buyer" : ""}`}
                  </small>
                </div>
              </div>

              <div
                className="honest-review-stars"
                aria-label={
                  review.isPlaceholder ? "Star rating placeholder" : `${review.rating} out of 5 stars`
                }
              >
                {[1, 2, 3, 4, 5].map((star) => (
                  <Star
                    key={star}
                    size={14}
                    fill={!review.isPlaceholder && star <= review.rating ? "#f59e0b" : "none"}
                    stroke={review.isPlaceholder ? "#94a3b8" : "#f59e0b"}
                  />
                ))}
                <span>{review.isPlaceholder ? "[Star Rating]" : `${review.rating}.0 / 5`}</span>
              </div>

              <p className="honest-review-body">
                {review.isPlaceholder
                  ? "[Review Text — Reserved for real buyer review after delivery]"
                  : review.reviewText}
              </p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

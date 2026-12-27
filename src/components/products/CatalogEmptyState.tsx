import Link from "next/link";
import { ArrowRight, RotateCcw, ShoppingBag } from "lucide-react";
import type { CatalogState } from "@/lib/products";
import { Loader } from "@/components/ui/Loader";
import { RetryButton } from "@/components/ui/RetryButton";

const messages: Record<Exclude<CatalogState, "ready">, { title: string; body: string }> = {
  "not-configured": {
    title: "New arrivals are on the way",
    body: "Our catalog is currently being stocked. Browse our 14 departments below while verified listings go live.",
  },
  unavailable: {
    title: "We couldn't load products right now",
    body: "Please refresh or try again in a moment. We never display stale prices or unverified stock.",
  },
  empty: {
    title: "Fresh inventory arriving soon",
    body: "Explore our store departments and check back shortly as new verified products are published.",
  },
};

export function CatalogEmptyState({ state, compact = false }: { state: CatalogState; compact?: boolean }) {
  if (state === "ready") return null;
  const message = messages[state];
  return (
    <div className={`catalog-empty ${compact ? "catalog-empty-compact" : ""}`} role="status">
      <span className="catalog-empty-icon">
        <ShoppingBag size={24} />
      </span>
      <div>
        <h2>{message.title}</h2>
        <p>{message.body}</p>
      </div>
      <Link className="button button-outline" href="#departments">
        Browse Departments <ArrowRight size={15} />
      </Link>
    </div>
  );
}

export function CatalogLoadingState({ label = "Loading products…" }: { label?: string }) {
  return (
    <div className="catalog-empty catalog-empty-compact" aria-live="polite" aria-busy="true">
      <Loader label={label} />
    </div>
  );
}

export function CatalogErrorState({
  onRetry,
  search = false,
  title,
  body,
}: {
  onRetry?: () => void;
  search?: boolean;
  title?: string;
  body?: string;
}) {
  return (
    <div className="catalog-empty catalog-empty-compact" role="alert">
      <span className="catalog-empty-icon">
        <ShoppingBag size={24} />
      </span>
      <div>
        <h2>
          {title ?? (search ? "We couldn't load search results" : "We couldn't load products right now")}
        </h2>
        <p>
          {body ??
            (search
              ? "The search request did not complete. Try again; this is not an empty result."
              : "Please refresh or try again in a moment. We never display stale prices or unverified stock.")}
        </p>
      </div>
      {onRetry ? (
        <button className="button button-outline" type="button" onClick={onRetry}>
          <RotateCcw size={15} /> Try again
        </button>
      ) : (
        <RetryButton />
      )}
    </div>
  );
}

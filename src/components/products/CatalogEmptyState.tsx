import Link from "next/link";
import { ArrowRight, ShoppingBag } from "lucide-react";
import type { CatalogState } from "@/lib/products";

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

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Category } from "@/types/category";
import type { Product } from "@/types/product";
import type { CatalogState } from "@/lib/products";
import { ShopBrowser, type ProductResultsState } from "@/components/products/ProductFilters";

type SearchResultsProps = {
  initialQuery: string;
  initialProducts: Product[];
  initialStatus: "success" | "error";
  categories: Category[];
  catalogState?: CatalogState;
  initialCategory?: string;
  initialSubcategory?: string;
  initialSort?: string;
};

type SearchApiPayload = { products?: unknown; error?: unknown };

function errorState(message: string): ProductResultsState<Product> {
  return { status: "error", products: [], error: new Error(message) };
}

/** Owns only the search request; catalogue/filter state stays in ShopBrowser. */
export function SearchResults({
  initialQuery,
  initialProducts,
  initialStatus,
  categories,
  catalogState = "ready",
  initialCategory = "all",
  initialSubcategory = "",
  initialSort = "featured",
}: SearchResultsProps) {
  const router = useRouter();
  const [activeQuery, setActiveQuery] = useState(initialQuery);
  const [results, setResults] = useState<ProductResultsState<Product>>(() =>
    initialStatus === "error"
      ? errorState("The search request did not complete")
      : { status: "success", products: initialProducts },
  );
  const requestRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      controllerRef.current?.abort();
    };
  }, []);

  // A server navigation can supply a new initial result without causing an
  // automatic request. Explicit submit/retry is the only client fetch trigger.
  useEffect(() => {
    setActiveQuery(initialQuery);
    setResults(
      initialStatus === "error"
        ? errorState("The search request did not complete")
        : { status: "success", products: initialProducts },
    );
  }, [initialQuery, initialStatus, initialProducts]);

  const loadSearch = useCallback(
    async (nextQuery: string) => {
      const query = nextQuery.trim();
      const request = ++requestRef.current;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setActiveQuery(query);
      setResults((current) => ({ status: "loading", products: current.products }));

      if (!query) {
        router.push("/search");
        return;
      }

      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const payload = (await response.json()) as SearchApiPayload;
        if (!response.ok || !Array.isArray(payload.products)) {
          throw new Error(typeof payload.error === "string" ? payload.error : "Search failed");
        }
        if (!mountedRef.current || request !== requestRef.current) return;
        setResults({ status: "success", products: payload.products as Product[] });
        // Update the shareable URL without triggering a second server render.
        try {
          window.history.replaceState(window.history.state, "", `/search?q=${encodeURIComponent(query)}`);
        } catch {
          // History can be restricted in embedded previews; results still work.
        }
      } catch (error) {
        if (!mountedRef.current || request !== requestRef.current || controller.signal.aborted) return;
        setResults(
          errorState(error instanceof Error ? error.message : "The search request did not complete"),
        );
      }
    },
    [router],
  );

  return (
    <ShopBrowser
      products={results.products}
      resultsState={results}
      categories={categories}
      catalogState={catalogState}
      initialCategory={initialCategory}
      initialSubcategory={initialSubcategory}
      initialQuery={activeQuery}
      initialSort={initialSort}
      onQuerySubmit={loadSearch}
      onRetrySearch={loadSearch}
    />
  );
}

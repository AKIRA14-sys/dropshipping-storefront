"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { isProductOnSale, productActualPrices, productHasStock } from "@/lib/catalog-helpers";
import { extractFilterableAttributeEntries } from "@/lib/product-attributes";
import { useProducts } from "@/hooks/useProducts";
import type { Category, Subcategory } from "@/types/category";
import type { Product } from "@/types/product";
import type { CatalogState } from "@/lib/products";
import { ProductGrid } from "@/components/products/ProductGrid";
import {
  CatalogEmptyState,
  CatalogErrorState,
  CatalogLoadingState,
} from "@/components/products/CatalogEmptyState";

function uniqueValues(products: Product[], getter: (product: Product) => string | null) {
  return [...new Set(products.map(getter).filter((value): value is string => Boolean(value)))].sort((a, b) =>
    a.localeCompare(b),
  );
}

const SORTS = ["featured", "newest", "popular", "price-low", "price-high", "name"];

export type ProductResultsState<T> =
  | { status: "idle" | "loading" | "success"; products: T[] }
  | { status: "error"; products: T[]; error: Error };

export function ShopBrowser({
  products: catalogProducts,
  categories,
  catalogState = "ready",
  initialCategory = "all",
  initialSubcategory = "",
  initialQuery = "",
  initialSort = "featured",
  navigateOnCategorySelect = false,
  resultsState,
  onRetrySearch,
  onQuerySubmit,
}: {
  products: Product[];
  categories: Category[];
  catalogState?: CatalogState;
  initialCategory?: string;
  initialSubcategory?: string;
  initialQuery?: string;
  initialSort?: string;
  navigateOnCategorySelect?: boolean;
  /** Search has its own request state; it must not inherit a catalogue error. */
  resultsState?: ProductResultsState<Product>;
  onRetrySearch?: (query: string) => void;
  onQuerySubmit?: (query: string) => void;
}) {
  const router = useRouter();
  const products = resultsState?.products ?? catalogProducts;
  const currencies = useMemo(
    () => uniqueValues(products, (product) => product.currency_code.toUpperCase()),
    [products],
  );
  const defaultCurrency = currencies.length === 1 ? currencies[0] : "all";
  const initialPrices =
    defaultCurrency === "all"
      ? []
      : products
          .filter((product) => product.currency_code.toUpperCase() === defaultCurrency)
          .flatMap(productActualPrices);
  const initialMin = initialPrices.length ? Math.floor(Math.min(...initialPrices)) : 0;
  const initialMax = initialPrices.length ? Math.ceil(Math.max(...initialPrices)) : 0;
  const validInitialSort =
    SORTS.includes(initialSort) &&
    !((initialSort === "price-low" || initialSort === "price-high") && defaultCurrency === "all")
      ? initialSort
      : "featured";

  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(initialCategory);
  const [subcategory, setSubcategory] = useState(initialSubcategory);
  const [currencyCode, setCurrencyCode] = useState(defaultCurrency);
  const [sortBy, setSortBy] = useState(validInitialSort);
  const [saleOnly, setSaleOnly] = useState(false);
  const [availability, setAvailability] = useState<"all" | "in-stock" | "out-of-stock">("all");
  const [brand, setBrand] = useState("");
  const [attributes, setAttributes] = useState<Record<string, string>>({});
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [minPrice, setMinPrice] = useState(initialMin);
  const [maxPrice, setMaxPrice] = useState(initialMax);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    setSubcategory(initialSubcategory);
  }, [initialSubcategory]);

  useEffect(() => {
    setSortBy(validInitialSort);
  }, [validInitialSort]);

  useEffect(() => {
    setCurrencyCode(defaultCurrency);
    setMinPrice(initialMin);
    setMaxPrice(initialMax);
  }, [defaultCurrency, initialMin, initialMax]);

  const brands = useMemo(() => uniqueValues(products, (product) => product.brand), [products]);

  const subcategories = useMemo(() => {
    const seen = new Set<string>();
    const list: Subcategory[] = [];
    for (const dept of categories) {
      if (category !== "all" && dept.slug !== category) continue;
      for (const item of dept.subcategories) {
        if (seen.has(item.slug)) continue;
        seen.add(item.slug);
        list.push(item);
      }
    }
    return list;
  }, [categories, category]);

  useEffect(() => {
    if (subcategory && !subcategories.some((item) => item.slug === subcategory)) {
      setSubcategory("");
    }
  }, [subcategories, subcategory]);

  const attributeFacets = useMemo(() => {
    const values = new Map<string, Set<string>>();
    for (const product of products) {
      for (const [key, list] of extractFilterableAttributeEntries(product.attributes)) {
        const current = values.get(key) ?? new Set<string>();
        for (const item of list) current.add(item);
        values.set(key, current);
      }
      for (const variant of product.variants) {
        for (const [key, raw] of Object.entries(variant.options)) {
          if (!raw || !raw.trim()) continue;
          const current = values.get(key) ?? new Set<string>();
          current.add(raw.trim());
          values.set(key, current);
        }
      }
    }
    return [...values.entries()]
      .map(([key, valueSet]) => ({ key, values: [...valueSet].sort((a, b) => a.localeCompare(b)) }))
      .filter((facet) => facet.values.length > 1);
  }, [products]);

  const hasSaleProducts = products.some(isProductOnSale);
  const hasOutOfStock = products.some((product) => !productHasStock(product));
  const hasInStock = products.some(productHasStock);
  const hasPopularity = products.some((product) => (product.paid_units_sold ?? 0) > 0);

  const filtered = useProducts(products, {
    query,
    category,
    subcategory,
    minPrice,
    maxPrice,
    currencyCode,
    saleOnly,
    availability,
    brand,
    attributes,
    sortBy,
  });

  const selectedCurrencyPrices =
    currencyCode === "all"
      ? []
      : products
          .filter((product) => product.currency_code.toUpperCase() === currencyCode)
          .flatMap(productActualPrices);
  const selectedCurrencyMaximum = selectedCurrencyPrices.length
    ? Math.ceil(Math.max(...selectedCurrencyPrices))
    : 0;

  function selectDepartment(nextSlug: string) {
    if (navigateOnCategorySelect) {
      if (nextSlug === "all") {
        router.push("/shop");
      } else {
        router.push(`/categories/${encodeURIComponent(nextSlug)}`);
      }
      return;
    }
    setCategory(nextSlug);
    setSubcategory("");
  }

  function changeCurrency(next: string) {
    setCurrencyCode(next);
    if (next === "all") {
      setMinPrice(0);
      setMaxPrice(0);
      if (sortBy === "price-low" || sortBy === "price-high") setSortBy("featured");
      return;
    }
    const prices = products
      .filter((product) => product.currency_code.toUpperCase() === next)
      .flatMap(productActualPrices);
    const nextMin = prices.length ? Math.floor(Math.min(...prices)) : 0;
    const nextMax = prices.length ? Math.ceil(Math.max(...prices)) : 0;
    setMinPrice(nextMin);
    setMaxPrice(nextMax);
  }

  function clearQuery() {
    setQuery("");
    // SearchResults owns the server query. Clearing the visible keyword must
    // also leave that result set rather than filtering the old response locally.
    onQuerySubmit?.("");
  }

  function clearFilters() {
    setCategory(navigateOnCategorySelect ? initialCategory : "all");
    setSubcategory("");
    setQuery("");
    setSaleOnly(false);
    setAvailability("all");
    setBrand("");
    setAttributes({});
    setCurrencyCode(defaultCurrency);
    setMinPrice(initialMin);
    setMaxPrice(initialMax);
    setSortBy(validInitialSort);
  }

  const filterCount =
    Number(category !== (navigateOnCategorySelect ? initialCategory : "all")) +
    Number(Boolean(subcategory)) +
    Number(Boolean(query)) +
    Number(saleOnly) +
    Number(availability !== "all") +
    Number(Boolean(brand)) +
    Object.values(attributes).filter(Boolean).length +
    Number(currencyCode !== defaultCurrency) +
    Number(
      currencyCode !== "all" &&
        (minPrice !== (currencyCode === defaultCurrency ? initialMin : 0) ||
          maxPrice !== (currencyCode === defaultCurrency ? initialMax : 0)),
    );

  return (
    <div className="shop-layout">
      <button
        className="mobile-filter-toggle"
        type="button"
        aria-expanded={mobileFiltersOpen}
        aria-controls="product-filters"
        onClick={() => setMobileFiltersOpen((value) => !value)}
      >
        <SlidersHorizontal size={17} /> Filters{filterCount > 0 ? ` (${filterCount})` : ""}
      </button>
      {mobileFiltersOpen && (
        <button
          className="filter-backdrop"
          type="button"
          aria-label="Close filters"
          onClick={() => setMobileFiltersOpen(false)}
        />
      )}
      <aside className={`filter-panel ${mobileFiltersOpen ? "filters-open" : ""}`} id="product-filters">
        <div className="filter-heading">
          <h2>
            <SlidersHorizontal size={17} /> Refine
          </h2>
          <button className="text-button" type="button" onClick={clearFilters}>
            Clear all
          </button>
          <button
            className="filter-close"
            type="button"
            onClick={() => setMobileFiltersOpen(false)}
            aria-label="Close filters"
          >
            <X size={19} />
          </button>
        </div>
        <label className="filter-label" htmlFor="shop-search">
          Search catalog
        </label>
        <form
          className="filter-search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            onQuerySubmit?.(query);
          }}
        >
          {onQuerySubmit ? (
            <button type="submit" aria-label="Run search">
              <Search size={16} />
            </button>
          ) : (
            <Search size={16} />
          )}
          <input
            id="shop-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Name, brand or keyword"
          />
          <button type="button" aria-label="Clear search" onClick={clearQuery} disabled={!query}>
            <X size={14} />
          </button>
        </form>
        <div className="filter-group">
          <h3>Departments</h3>
          <button
            type="button"
            className={`filter-option ${category === "all" ? "selected" : ""}`}
            onClick={() => selectDepartment("all")}
          >
            All departments <span>{catalogState === "ready" ? products.length : "—"}</span>
          </button>
          {categories.map((item) => (
            <button
              type="button"
              key={item.slug}
              className={`filter-option ${category === item.slug ? "selected" : ""}`}
              onClick={() => selectDepartment(item.slug)}
            >
              {item.name}
              <span>
                {catalogState === "ready"
                  ? products.filter((product) => product.category_slug === item.slug).length
                  : "—"}
              </span>
            </button>
          ))}
        </div>
        {subcategories.length > 0 && (
          <label className="filter-field">
            <span>Subcategory</span>
            <select value={subcategory} onChange={(event) => setSubcategory(event.target.value)}>
              <option value="">All subcategories</option>
              {subcategories.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {brands.length > 0 && (
          <label className="filter-field">
            <span>Brand</span>
            <select value={brand} onChange={(event) => setBrand(event.target.value)}>
              <option value="">All brands</option>
              {brands.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        )}
        {currencies.length > 1 && (
          <label className="filter-field">
            <span>Currency</span>
            <select value={currencyCode} onChange={(event) => changeCurrency(event.target.value)}>
              <option value="all">All listed currencies</option>
              {currencies.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </label>
        )}
        {currencies.length > 1 && currencyCode === "all" && (
          <p className="currency-filter-note">
            Choose a currency to set a price range. No currency conversion is applied.
          </p>
        )}
        {currencyCode !== "all" && (
          <div className="filter-group">
            <h3>Price range · {currencyCode}</h3>
            <div className="price-inputs">
              <label>
                <span>From</span>
                <input
                  aria-label={`Minimum price in ${currencyCode}`}
                  type="number"
                  min={0}
                  max={selectedCurrencyMaximum}
                  value={minPrice}
                  onChange={(event) =>
                    setMinPrice(Math.min(selectedCurrencyMaximum, Math.max(0, Number(event.target.value))))
                  }
                />
              </label>
              <label>
                <span>To</span>
                <input
                  aria-label={`Maximum price in ${currencyCode}`}
                  type="number"
                  min={minPrice}
                  max={selectedCurrencyMaximum}
                  value={maxPrice}
                  onChange={(event) =>
                    setMaxPrice(
                      Math.max(minPrice, Math.min(selectedCurrencyMaximum, Number(event.target.value))),
                    )
                  }
                />
              </label>
            </div>
            <small>Price values use the selected product currency; no exchange conversion.</small>
          </div>
        )}
        {hasSaleProducts && (
          <label className="check-filter">
            <input
              type="checkbox"
              checked={saleOnly}
              onChange={(event) => setSaleOnly(event.target.checked)}
            />
            <span>Current offers</span>
          </label>
        )}
        {(hasInStock || hasOutOfStock) && (
          <label className="filter-field">
            <span>Availability</span>
            <select
              value={availability}
              onChange={(event) => setAvailability(event.target.value as typeof availability)}
            >
              <option value="all">All availability</option>
              {hasInStock && <option value="in-stock">In stock</option>}
              {hasOutOfStock && <option value="out-of-stock">Out of stock</option>}
            </select>
          </label>
        )}
        {attributeFacets.map((facet) => (
          <label className="filter-field" key={facet.key}>
            <span>
              {facet.key.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase())}
            </span>
            <select
              value={attributes[facet.key] ?? ""}
              onChange={(event) =>
                setAttributes((current) => ({ ...current, [facet.key]: event.target.value }))
              }
            >
              <option value="">All</option>
              {facet.values.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        ))}
      </aside>
      <section className="catalogue" aria-label="Product results">
        <div className="catalogue-toolbar">
          <p>
            <strong>{filtered.length}</strong> product{filtered.length === 1 ? "" : "s"}
            {query && (
              <>
                {" "}
                for <strong>“{query}”</strong>{" "}
                <button className="clear-query" type="button" aria-label="Clear search" onClick={clearQuery}>
                  <X size={13} />
                </button>
              </>
            )}
          </p>
          <label className="sort-label">
            Sort by{" "}
            <select value={sortBy} onChange={(event) => setSortBy(event.target.value)}>
              <option value="featured">Featured</option>
              <option value="newest">Newest</option>
              {hasPopularity && <option value="popular">Best sellers</option>}
              {currencyCode !== "all" && (
                <>
                  <option value="price-low">Price: low to high</option>
                  <option value="price-high">Price: high to low</option>
                </>
              )}
              <option value="name">Name</option>
            </select>
          </label>
        </div>
        {resultsState?.status === "loading" ? (
          <CatalogLoadingState label={initialQuery ? "Loading search results…" : "Loading products…"} />
        ) : resultsState?.status === "error" ? (
          <CatalogErrorState
            search={Boolean(initialQuery)}
            onRetry={onRetrySearch ? () => onRetrySearch(query) : undefined}
          />
        ) : !resultsState && catalogState === "unavailable" ? (
          <CatalogErrorState />
        ) : !resultsState && catalogState !== "ready" ? (
          <CatalogEmptyState state={catalogState} />
        ) : filtered.length ? (
          <ProductGrid products={filtered} />
        ) : (
          <div className="empty-state">
            <span className="empty-icon">
              <Search size={24} />
            </span>
            <h2>No products match these filters.</h2>
            <p>Try a different keyword or remove one of your filters.</p>
            <button className="button button-dark" type="button" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

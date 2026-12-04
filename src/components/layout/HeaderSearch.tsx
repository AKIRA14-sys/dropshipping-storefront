"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Search, ArrowUpRight, Clock3, X, Layers3 } from "lucide-react";

interface Suggestion {
  label: string;
  subline: string;
  href: string;
  kind: "product" | "category" | "subcategory" | "recent";
}

const RECENT_KEY = "storefront.recent-searches.v1";

export function HeaderSearch() {
  const router = useRouter();
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const search = query.trim();

  useEffect(() => {
    try {
      const value: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]");
      if (Array.isArray(value)) {
        setRecent(value.filter((item): item is string => typeof item === "string").slice(0, 6));
      }
    } catch {
      window.localStorage.removeItem(RECENT_KEY);
    }
  }, []);

  useEffect(() => {
    if (search.length < 2) {
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/search/suggestions?q=${encodeURIComponent(search)}`, {
          signal: controller.signal,
        });
        const payload = (await response.json()) as { suggestions?: Suggestion[] };
        setSuggestions(Array.isArray(payload.suggestions) ? payload.suggestions : []);
      } catch {
        if (!controller.signal.aborted) setSuggestions([]);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [search]);

  const visible: Suggestion[] =
    search.length >= 2
      ? suggestions.slice(0, 8)
      : recent.map((term) => ({
          label: term,
          subline: "Recent search",
          href: `/search?q=${encodeURIComponent(term)}`,
          kind: "recent" as const,
        }));

  useEffect(() => {
    setActiveIndex(-1);
  }, [search, open]);

  function rememberSearchTerm(term: string) {
    const next = [term, ...recent.filter((existing) => existing.toLowerCase() !== term.toLowerCase())].slice(
      0,
      6,
    );
    setRecent(next);
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (open && activeIndex >= 0 && activeIndex < visible.length) {
      const chosen = visible[activeIndex];
      setOpen(false);
      setActiveIndex(-1);
      if (chosen.kind === "recent") setQuery(chosen.label);
      router.push(chosen.href);
      return;
    }
    if (!search) return;
    rememberSearchTerm(search);
    setOpen(false);
    setActiveIndex(-1);
    router.push(`/search?q=${encodeURIComponent(search)}`);
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
        setActiveIndex(-1);
      }
      return;
    }
    if (!visible.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) setOpen(true);
      setActiveIndex((prev) => (prev + 1) % visible.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
      setActiveIndex((prev) => (prev <= 0 ? visible.length - 1 : prev - 1));
    }
  }

  function clearRecent() {
    setRecent([]);
    window.localStorage.removeItem(RECENT_KEY);
  }

  const isExpanded = open && visible.length > 0;
  const activeOptionId =
    isExpanded && activeIndex >= 0 && activeIndex < visible.length
      ? `${listboxId}-option-${activeIndex}`
      : undefined;

  return (
    <form
      ref={formRef}
      className="header-search"
      action="/search"
      role="search"
      onSubmit={submit}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!formRef.current?.contains(event.relatedTarget)) {
          setOpen(false);
          setActiveIndex(-1);
        }
      }}
    >
      <Search size={18} aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        name="q"
        role="combobox"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={onInputKeyDown}
        placeholder="Search products, departments or brands"
        aria-label="Search products, departments or brands"
        aria-autocomplete="list"
        aria-expanded={isExpanded}
        aria-controls={listboxId}
        aria-activedescendant={activeOptionId}
        autoComplete="off"
      />
      {query && (
        <button
          className="clear-search"
          type="button"
          aria-label="Clear search"
          onClick={() => {
            setQuery("");
            setActiveIndex(-1);
            inputRef.current?.focus();
          }}
        >
          <X size={15} />
        </button>
      )}
      <button type="submit">Search</button>
      {isExpanded && (
        <div className="search-suggestions" id={listboxId} role="listbox" aria-label="Search suggestions">
          {!search && recent.length > 0 && (
            <div className="recent-search-tools">
              <span>Recent searches</span>
              <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={clearRecent}>
                Clear history
              </button>
            </div>
          )}
          {visible.map((item, index) => {
            const selected = index === activeIndex;
            return (
              <Link
                id={`${listboxId}-option-${index}`}
                key={`${item.kind}:${item.href}`}
                href={item.href}
                role="option"
                aria-selected={selected}
                className={`search-suggestion ${selected ? "is-selected" : ""}`.trim()}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => {
                  setOpen(false);
                  setActiveIndex(-1);
                  if (item.kind === "recent") setQuery(item.label);
                }}
              >
                <span className="search-suggestion-icon">
                  {item.kind === "recent" ? (
                    <Clock3 size={16} />
                  ) : item.kind === "category" || item.kind === "subcategory" ? (
                    <Layers3 size={16} />
                  ) : (
                    <Search size={16} />
                  )}
                </span>
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.subline}</small>
                </span>
                <ArrowUpRight size={15} />
              </Link>
            );
          })}
          {search.length >= 2 && (
            <button className="search-all" type="submit">
              Search all results for “{search}” <ArrowUpRight size={14} />
            </button>
          )}
        </div>
      )}
    </form>
  );
}

"use client";

import { useId } from "react";
import type { Product } from "@/types/product";
import {
  buildOptionGroups,
  colourSwatchStyle,
  evaluateSelection,
  optionValueState,
  type VariantOptions,
} from "@/lib/variant-selection";
import type { ProductVariant } from "@/types/product";

export interface VariantSelectorProps {
  product: Product;
  options: VariantOptions;
  onChange: (next: VariantOptions) => void;
  /** Option keys the customer tried to skip, so the UI can flag them. */
  invalidKeys?: string[];
  /** Simple variants (single label, no option keys) still need a pick. */
  simpleVariantId?: string;
  onSimpleVariantChange?: (variantId: string) => void;
  disabled?: boolean;
  compact?: boolean;
}

const GROUP_HINTS: Record<string, string> = {
  size: "Pick the size that fits you",
  storage: "Choose how much space you need",
};

export function VariantSelector({
  product,
  options,
  onChange,
  invalidKeys = [],
  simpleVariantId = "",
  onSimpleVariantChange,
  disabled = false,
  compact = false,
}: VariantSelectorProps) {
  const baseId = useId();
  const groups = buildOptionGroups(product);

  // Variants that carry a label/SKU/stock but no option keys cannot be resolved
  // by combination, so expose them as a single list instead.
  if (!groups.length) {
    if (!product.variants.length) return null;
    return (
      <fieldset className={`variant-group${compact ? " variant-group-compact" : ""}`}>
        <legend className="variant-legend">Option</legend>
        <div className="variant-chips" role="radiogroup" aria-label="Option">
          {product.variants.map((variant) => {
            const soldOut = variant.stock_quantity <= 0;
            const selected = variant.id === simpleVariantId;
            return (
              <button
                key={variant.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled || soldOut}
                className={`variant-chip${selected ? " is-selected" : ""}${soldOut ? " is-unavailable" : ""}`}
                onClick={() => onSimpleVariantChange?.(variant.id)}
              >
                <span>{variant.label || "Selected option"}</span>
                {soldOut && <span className="variant-chip-note">Sold out</span>}
              </button>
            );
          })}
        </div>
      </fieldset>
    );
  }

  return (
    <div className="variant-selector">
      {groups.map((group) => {
        const errorId = `${baseId}-${group.key}-error`;
        const isValid = options[group.key]?.trim();
        const showError = invalidKeys.includes(group.key) && !isValid;
        return (
          <fieldset
            key={group.key}
            className={`variant-group${compact ? " variant-group-compact" : ""}${
              showError ? " has-error" : ""
            }`}
            aria-invalid={showError || undefined}
            aria-describedby={showError ? errorId : undefined}
          >
            <legend className="variant-legend">
              <span>
                {group.label}
                {isValid && <span className="variant-chosen"> · {options[group.key]}</span>}
              </span>
              {GROUP_HINTS[group.key] && <span className="variant-hint">{GROUP_HINTS[group.key]}</span>}
            </legend>

            <div className="variant-chips" role="radiogroup" aria-label={group.label}>
              {group.values.map((value) => {
                const state = optionValueState(product, group.key, value, options);
                const selected = state === "selected";
                const unavailable = state === "unavailable";
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={unavailable ? `${value} (unavailable)` : value}
                    disabled={disabled || (unavailable && !selected)}
                    className={`variant-chip${selected ? " is-selected" : ""}${
                      unavailable ? " is-unavailable" : ""
                    }${group.isColour ? " is-colour" : ""}`}
                    onClick={() => onChange({ ...options, [group.key]: value })}
                  >
                    {group.isColour && (
                      <span className="variant-swatch" style={colourSwatchStyle(value)} aria-hidden="true" />
                    )}
                    <span>{value}</span>
                  </button>
                );
              })}
            </div>

            {showError && (
              <p className="variant-error" id={errorId} role="alert">
                Please select a {group.label.toLowerCase()}.
              </p>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}

/** Convenience helper for callers that only need the resolved variant. */
export function resolveVariant(product: Product, options: VariantOptions): ProductVariant | null {
  return evaluateSelection(product, options).variant;
}

import type { ProductAttributeValue, ProductAttributes } from "@/types/product";

export const PROSE_ATTRIBUTE_KEYS = new Set(["short_description", "key_features"]);
export const STRUCTURED_ATTRIBUTE_KEYS = new Set(["short_description", "key_features", "specifications"]);
const MAX_FACET_VALUE_LENGTH = 80;

function isMeasurementObject(value: unknown): value is { value: number; unit: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as { value?: unknown; unit?: unknown };
  return (
    typeof candidate.value === "number" &&
    Number.isFinite(candidate.value) &&
    typeof candidate.unit === "string" &&
    Boolean(candidate.unit.trim())
  );
}

function isPlainRecord(value: unknown): value is Record<string, ProductAttributeValue> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && !isMeasurementObject(value);
}

export function formatAttributeValue(value: ProductAttributeValue): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
    return items.length ? items.join(", ") : null;
  }
  if (isMeasurementObject(value)) {
    return `${value.value} ${value.unit.trim()}`;
  }
  return null;
}

export function extractFacetValuesForValue(value: ProductAttributeValue): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => Boolean(item) && item.length <= MAX_FACET_VALUE_LENGTH);
  }
  if (isPlainRecord(value)) return [];
  const formatted = formatAttributeValue(value);
  return formatted && formatted.length <= MAX_FACET_VALUE_LENGTH ? [formatted] : [];
}

export function extractFilterableAttributeEntries(
  attributes: ProductAttributes | null | undefined,
): [string, string[]][] {
  if (!attributes || typeof attributes !== "object") return [];
  const merged = new Map<string, Set<string>>();

  const addValues = (key: string, raw: ProductAttributeValue) => {
    if (!key || PROSE_ATTRIBUTE_KEYS.has(key)) return;
    const extracted = extractFacetValuesForValue(raw);
    if (!extracted.length) return;
    const bucket = merged.get(key) ?? new Set<string>();
    for (const item of extracted) bucket.add(item);
    merged.set(key, bucket);
  };

  for (const [key, raw] of Object.entries(attributes)) {
    if (key === "specifications" && isPlainRecord(raw)) {
      for (const [specKey, specValue] of Object.entries(raw)) {
        addValues(specKey, specValue);
      }
      continue;
    }
    if (STRUCTURED_ATTRIBUTE_KEYS.has(key)) continue;
    addValues(key, raw);
  }

  return [...merged.entries()].map(([key, set]) => [key, [...set]]);
}

export function extractSearchableAttributeStrings(
  attributes: ProductAttributes | null | undefined,
): string[] {
  if (!attributes || typeof attributes !== "object") return [];
  const tokens: string[] = [];

  const visit = (value: ProductAttributeValue, depth = 0) => {
    if (value === null || value === undefined || depth > 4) return;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) tokens.push(trimmed);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      tokens.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (isMeasurementObject(value)) {
      tokens.push(`${value.value} ${value.unit.trim()}`, `${value.value}${value.unit.trim()}`);
      return;
    }
    if (isPlainRecord(value)) {
      for (const [key, nested] of Object.entries(value)) {
        tokens.push(key.replaceAll("_", " "));
        visit(nested, depth + 1);
      }
    }
  };

  for (const [key, value] of Object.entries(attributes)) {
    if (!STRUCTURED_ATTRIBUTE_KEYS.has(key)) {
      tokens.push(key.replaceAll("_", " "));
    }
    visit(value, 0);
  }

  return tokens;
}

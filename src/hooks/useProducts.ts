import { useMemo } from "react";
import {
  isProductOnSale,
  productActualPrices,
  productDisplayPrice,
  productHasStock,
} from "@/lib/catalog-helpers";
import {
  extractFilterableAttributeEntries,
  extractSearchableAttributeStrings,
} from "@/lib/product-attributes";
import type { Product } from "@/types/product";

export interface ProductFilters {
  query: string;
  category: string;
  subcategory: string;
  minPrice: number;
  maxPrice: number;
  currencyCode: string;
  saleOnly: boolean;
  availability: "all" | "in-stock" | "out-of-stock";
  brand: string;
  attributes: Record<string, string>;
  sortBy: string;
}

function attributeValuesForKey(product: Product, key: string): string[] {
  const values = new Set<string>();
  for (const [entryKey, entryValues] of extractFilterableAttributeEntries(product.attributes)) {
    if (entryKey === key) {
      for (const item of entryValues) values.add(item);
    }
  }
  for (const variant of product.variants) {
    if (variant.options[key]) values.add(variant.options[key]);
  }
  return [...values];
}

export function filterAndSortProducts(products: Product[], filters: ProductFilters): Product[] {
  const normalizedQuery = filters.query.trim().toLocaleLowerCase();
  const queryTerms = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  const result = products.filter((product) => {
    const attributeSearch = extractSearchableAttributeStrings(product.attributes);
    const variantSearch = product.variants.flatMap((variant) => [
      variant.label,
      ...Object.values(variant.options),
    ]);
    const searchable = [
      product.name,
      product.description,
      product.brand,
      product.category_name,
      product.subcategory_name,
      ...product.search_terms,
      ...attributeSearch,
      ...variantSearch,
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase();

    const matchesText = queryTerms.length === 0 || queryTerms.every((term) => searchable.includes(term));
    const matchesCategory = filters.category === "all" || product.category_slug === filters.category;
    const matchesSubcategory = !filters.subcategory || product.subcategory_slug === filters.subcategory;
    const matchesCurrency =
      filters.currencyCode === "all" || product.currency_code.toUpperCase() === filters.currencyCode;
    const prices = productActualPrices(product);
    const matchesPrice =
      filters.currencyCode === "all" ||
      prices.some((price) => price >= filters.minPrice && price <= filters.maxPrice);
    const matchesSale = !filters.saleOnly || isProductOnSale(product);
    const stock = productHasStock(product);
    const matchesAvailability =
      filters.availability === "all" || (filters.availability === "in-stock" ? stock : !stock);
    const matchesBrand = !filters.brand || product.brand === filters.brand;
    const matchesAttributes = Object.entries(filters.attributes).every(
      ([key, value]) => !value || attributeValuesForKey(product, key).includes(value),
    );

    return (
      matchesText &&
      matchesCategory &&
      matchesSubcategory &&
      matchesCurrency &&
      matchesPrice &&
      matchesSale &&
      matchesAvailability &&
      matchesBrand &&
      matchesAttributes
    );
  });

  if (filters.sortBy === "price-low" && filters.currencyCode !== "all") {
    result.sort((a, b) => productDisplayPrice(a) - productDisplayPrice(b));
  } else if (filters.sortBy === "price-high" && filters.currencyCode !== "all") {
    result.sort((a, b) => productDisplayPrice(b) - productDisplayPrice(a));
  } else if (filters.sortBy === "name") {
    result.sort((a, b) => a.name.localeCompare(b.name));
  } else if (filters.sortBy === "popular") {
    result.sort((a, b) => (b.paid_units_sold ?? 0) - (a.paid_units_sold ?? 0));
  } else if (filters.sortBy === "newest") {
    result.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  } else {
    result.sort((a, b) => Number(b.featured) - Number(a.featured));
  }

  return result;
}

export function useProducts(products: Product[], filters: ProductFilters): Product[] {
  return useMemo(() => filterAndSortProducts(products, filters), [products, filters]);
}

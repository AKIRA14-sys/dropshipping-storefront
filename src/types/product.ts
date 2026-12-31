import type { CategorySlug } from "@/types/category";
import type { PreorderInfo } from "@/lib/preorder-contract";

export interface ProductMeasurement {
  value: number;
  unit: string;
}

export interface ProductAttributeObject {
  [key: string]: ProductAttributeValue | null | undefined;
}

export type ProductAttributeValue =
  string | number | boolean | string[] | ProductMeasurement | ProductAttributeObject | null | undefined;

export type ProductAttributes = Record<string, ProductAttributeValue>;

export interface ProductImage {
  id: string;
  image_url: string;
  card_image_url?: string | null;
  alt_text: string;
  sort_order: number;
}

/** Ordered option definition from `product_variant_options` (migration 012). */
export interface ProductVariantOption {
  option_key: string;
  option_label: string;
  display_as: "text" | "swatch";
  display_order: number;
  is_required: boolean;
  option_values: string[];
}

export interface ProductVariant {
  id: string;
  label: string;
  sku: string | null;
  options: Record<string, string>;
  price_ngn: number | null;
  stock_quantity: number;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  description: string;
  brand: string | null;
  price_ngn: number;
  compare_at_price_ngn: number | null;
  currency_code: string;
  category_id: string;
  category_slug: CategorySlug;
  category_name: string;
  subcategory_id: string | null;
  subcategory_slug: string | null;
  subcategory_name: string | null;
  image_url: string | null;
  card_image_url?: string | null;
  images: ProductImage[];
  variants: ProductVariant[];
  /**
   * Admin-ordered option groups (migration 012). Optional so hand-built Product
   * objects stay valid; the mapper always populates it (empty when unset).
   */
  variant_options?: ProductVariantOption[];
  /**
   * True when the catalog query could not load the product_variants embed (e.g.
   * a table permission failure), so the absence of variants cannot be trusted.
   * Products flagged this way must not be purchasable until data is verified.
   */
  variantsUnverified?: boolean;
  /**
   * Normalized Admin fulfilment configuration. `null`/absent means an untouched
   * legacy in-stock row; pre-order rows always use the lowercase internal type.
   */
  fulfilment?: PreorderInfo | null;
  attributes: ProductAttributes;
  search_terms: string[];
  featured: boolean;
  is_new_arrival: boolean;
  stock_quantity: number;
  created_at: string;
  paid_units_sold?: number;
  /**
   * Problem-Solving Finds classification (Admin contract, docs/problem-solving-contract.md).
   * A parallel discovery tag: the product keeps its normal category and subcategory.
   * Absent or unverified rows read as not marked.
   */
  is_problem_solving?: boolean;
  problem_solving_subcategory_slug?: string | null;
  problem_solving_subcategory_name?: string | null;
  /**
   * Optional demonstration video. Set only when Admin approved it and the URL passed the
   * same-host and format checks in product-video.ts. Null otherwise.
   */
  product_video_url?: string | null;
  product_video_poster_url?: string | null;
  product_video_title?: string | null;
}

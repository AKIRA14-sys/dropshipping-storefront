import { afterEach, describe, expect, it, vi } from "vitest";
import { canIndexSite } from "@/config/store";
import {
  isProductOnSale,
  productCompareAtPrice,
  productDisplayPrice,
  uniqueDepartmentSpotlight,
} from "@/lib/catalog-helpers";
import {
  extractFilterableAttributeEntries,
  extractSearchableAttributeStrings,
  formatAttributeValue,
} from "@/lib/product-attributes";
import { mapProduct } from "@/lib/product-mapper";
import { productJsonLd } from "@/lib/seo";
import { isOptimizableImageSrc } from "@/lib/utils";
import type { Product } from "@/types/product";

function sampleProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "test-phone",
    name: "Test Phone",
    description: "Dependable smartphone",
    brand: "NextBrand",
    price_ngn: 250000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "22222222-2222-4222-8222-222222222222",
    category_slug: "phones-mobile-devices",
    category_name: "Phones & Mobile Devices",
    subcategory_id: null,
    subcategory_slug: "smartphones",
    subcategory_name: "Smartphones",
    image_url: "https://proj.supabase.co/storage/v1/object/public/product-images/phone.webp",
    card_image_url: null,
    images: [
      {
        id: "img-1",
        image_url: "https://proj.supabase.co/storage/v1/object/public/product-images/phone.webp",
        alt_text: "Test Phone",
        sort_order: 0,
      },
    ],
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 5,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("uniqueDepartmentSpotlight", () => {
  it("never produces duplicate products when bestSellers and featured overlap in the same department", () => {
    const p1 = sampleProduct({ id: "p-1", category_slug: "electronics", featured: true });
    const p2 = sampleProduct({ id: "p-2", category_slug: "electronics", featured: true });
    const p3 = sampleProduct({ id: "p-3", category_slug: "gaming", featured: true });

    const spotlight = uniqueDepartmentSpotlight([p1, p2], [p1, p2, p3], 8);
    const ids = spotlight.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(["p-1", "p-3", "p-2"]);
  });
});

describe("variant-aware sale pricing", () => {
  it("detects sales for base products and variant products inheriting a discounted base price", () => {
    const simpleSale = sampleProduct({ price_ngn: 18000, compare_at_price_ngn: 24000 });
    expect(isProductOnSale(simpleSale)).toBe(true);
    expect(productCompareAtPrice(simpleSale)).toBe(24000);

    const variantSale = sampleProduct({
      price_ngn: 18000,
      compare_at_price_ngn: 24000,
      variants: [
        {
          id: "v-1",
          label: "Black",
          sku: null,
          options: { color: "Black" },
          price_ngn: null,
          stock_quantity: 4,
        },
        {
          id: "v-2",
          label: "Gold",
          sku: null,
          options: { color: "Gold" },
          price_ngn: 20000,
          stock_quantity: 2,
        },
      ],
    });
    expect(productDisplayPrice(variantSale)).toBe(18000);
    expect(isProductOnSale(variantSale)).toBe(true);
    expect(productCompareAtPrice(variantSale)).toBe(24000);

    const nonDiscountedVariants = sampleProduct({
      price_ngn: 18000,
      compare_at_price_ngn: 24000,
      variants: [
        { id: "v-1", label: "Pro", sku: null, options: { tier: "Pro" }, price_ngn: 25000, stock_quantity: 3 },
      ],
    });
    expect(isProductOnSale(nonDiscountedVariants)).toBe(false);
  });
});

describe("structured product attributes", () => {
  it("excludes prose keys and never emits [object Object] in filter facets", () => {
    const attributes = {
      short_description: "A long marketing paragraph that should never become a dropdown option.",
      key_features: ["Fast charging", "OLED panel"],
      color: "Midnight Blue",
      weight: { value: 195, unit: "g" },
      specifications: {
        ram: "8 GB",
        battery: { value: 5000, unit: "mAh" },
        nested_object: { unsupported: "shape" },
      },
    };

    expect(formatAttributeValue(attributes.weight)).toBe("195 g");
    expect(formatAttributeValue({ unsupported: "shape" })).toBeNull();

    const facets = new Map(extractFilterableAttributeEntries(attributes));
    expect(facets.has("short_description")).toBe(false);
    expect(facets.has("key_features")).toBe(false);
    expect(facets.has("nested_object")).toBe(false);
    expect(facets.get("color")).toEqual(["Midnight Blue"]);
    expect(facets.get("weight")).toEqual(["195 g"]);
    expect(facets.get("ram")).toEqual(["8 GB"]);
    expect(facets.get("battery")).toEqual(["5000 mAh"]);
    for (const values of facets.values()) {
      expect(values).not.toContain("[object Object]");
    }

    const searchTokens = extractSearchableAttributeStrings(attributes).join(" ").toLowerCase();
    expect(searchTokens).toContain("8 gb");
    expect(searchTokens).toContain("5000 mah");
    expect(searchTokens).not.toContain("[object object]");
  });
});

describe("mapProduct", () => {
  it("rejects products belonging to inactive or invalid categories and pairs generated card images", () => {
    expect(
      mapProduct({
        id: "1",
        slug: "hidden-item",
        name: "Hidden",
        price_ngn: 1000,
        category_id: "cat-1",
        categories: { slug: "electronics", name: "Electronics", active: false },
      }),
    ).toBeNull();

    const mapped = mapProduct({
      id: "1",
      slug: "camera-pro",
      name: "Camera Pro",
      price_ngn: "150000",
      currency_code: "ngn",
      category_id: "cat-1",
      categories: { slug: "custom-owner-department", name: "Custom Department", active: true },
      product_images: [
        {
          id: "img-orig",
          image_url: "https://proj.supabase.co/storage/v1/object/public/product-images/cam-original.webp",
          alt_text: "Front view",
          sort_order: 1,
        },
        {
          id: "img-card",
          image_url: "https://proj.supabase.co/storage/v1/object/public/product-images/cam-nextvo-card.webp",
          alt_text: "Card view",
          sort_order: 2,
        },
      ],
    });

    expect(mapped).not.toBeNull();
    expect(mapped?.category_slug).toBe("custom-owner-department");
    expect(mapped?.images).toHaveLength(1);
    expect(mapped?.card_image_url).toBe(
      "https://proj.supabase.co/storage/v1/object/public/product-images/cam-nextvo-card.webp",
    );
  });
});

describe("SEO, indexing, and image optimization guards", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks indexing for localhost or placeholder domains and omits placeholder URLs from JSON-LD", () => {
    vi.stubEnv("NEXT_PUBLIC_INDEXING_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://store.example.invalid");
    expect(canIndexSite()).toBe(false);

    const localImgProduct = sampleProduct({
      images: [{ id: "1", image_url: "/local-only.webp", alt_text: "Local", sort_order: 0 }],
    });
    const ld = productJsonLd(localImgProduct);
    expect(JSON.stringify(ld)).not.toContain("store.example.invalid");

    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://nextvo.shop");
    expect(canIndexSite()).toBe(true);
    const configuredLd = productJsonLd(localImgProduct);
    expect(configuredLd.image).toEqual(["https://nextvo.shop/local-only.webp"]);
  });

  it("distinguishes optimizable local/Supabase images from arbitrary external CDN URLs", () => {
    expect(isOptimizableImageSrc("/categories/fashion-category.webp")).toBe(true);
    expect(
      isOptimizableImageSrc("https://abc.supabase.co/storage/v1/object/public/product-images/item.webp"),
    ).toBe(true);
    expect(isOptimizableImageSrc("https://cdn.supplier-example.com/photo.jpg")).toBe(false);
  });
});

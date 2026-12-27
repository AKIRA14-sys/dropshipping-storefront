import { describe, expect, it } from "vitest";
import { buildProductSearchText, matchesProductSearch, normalizeSearchText } from "@/lib/product-search";
import type { Product, ProductAttributes } from "@/types/product";

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "product-headset",
    slug: "rgb-wireless-gaming-headset-x7",
    name: "RGB Wireless Gaming Headset X7",
    description: "Immersive audio for gaming and computer calls.",
    brand: "NEXTVO Audio",
    price_ngn: 25000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "category-gaming",
    category_slug: "gaming",
    category_name: "Gaming",
    subcategory_id: "subcategory-headsets",
    subcategory_slug: "gaming-headsets",
    subcategory_name: "Gaming Headsets",
    image_url: null,
    images: [
      { id: "image-1", image_url: "/headset-1.webp", alt_text: "Headset", sort_order: 0 },
      { id: "image-2", image_url: "/headset-2.webp", alt_text: "Headset side", sort_order: 1 },
    ],
    variants: [
      {
        id: "variant-black",
        label: "Black / Wireless",
        sku: "HEADSET-X7-BLACK",
        options: { colour: "Black", connectivity: "Wireless" },
        price_ngn: 25000,
        stock_quantity: 4,
      },
    ],
    variant_options: [
      {
        option_key: "colour",
        option_label: "Colour",
        display_as: "swatch",
        display_order: 0,
        is_required: true,
        option_values: ["Black", "White"],
      },
    ],
    attributes: {
      specifications: { microphone: "Noise cancelling", battery: "30 hours" },
    },
    search_terms: ["wireless headset", "RGB headset", "headphones", "computer headset"],
    featured: true,
    is_new_arrival: false,
    stock_quantity: 4,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("product search text and matching", () => {
  const headset = makeProduct();

  it.each([
    "RGB Wireless Gaming Headset X7",
    "gaming headset",
    "gaming",
    "headset",
    "wireless headset",
    "RGB headset",
    "gaming headsets",
    "gaming-headsets",
    "rgb_wireless_gaming_headset_x7",
    "Gaming",
    "Gaming Headsets",
    "headphones",
    "computer headset",
    "Noise cancelling",
    "Black",
    "Colour",
  ])("finds the headset for %s", (query) => {
    expect(matchesProductSearch(headset, query)).toBe(true);
  });

  it("matches category-only products without changing their display name", () => {
    const product = makeProduct({
      id: "wireless-audio",
      slug: "wireless-audio-x7",
      name: "Wireless Audio X7",
      description: "A compact audio device.",
      search_terms: [],
    });

    expect(product.name).toBe("Wireless Audio X7");
    expect(matchesProductSearch(product, "gaming headset")).toBe(true);
    expect(matchesProductSearch(product, "gaming-headsets")).toBe(true);
    expect(matchesProductSearch(product, "headset")).toBe(true);
    expect(matchesProductSearch(product, "wireless audio")).toBe(true);
    expect(matchesProductSearch(product, "gaming")).toBe(true);
  });

  it("supports approved aliases and plural category matching", () => {
    const toy = makeProduct({
      id: "toy",
      slug: "toy-product",
      name: "Toy product",
      category_slug: "toys-kids-baby",
      category_name: "Toys, Kids & Baby",
      subcategory_slug: "toys",
      subcategory_name: "Toys",
      search_terms: ["approved play alias"],
    });

    expect(matchesProductSearch(toy, "toy")).toBe(true);
    expect(matchesProductSearch(toy, "toys")).toBe(true);
    expect(matchesProductSearch(toy, "APPROVED   PLAY ALIAS")).toBe(true);
  });

  it("retains partial keyword searches and tolerates malformed optional relations", () => {
    expect(matchesProductSearch(headset, "head")).toBe(true);
    expect(matchesProductSearch(headset, "wireless")).toBe(true);

    const malformed = makeProduct({
      variants: [null] as unknown as Product["variants"],
      variant_options: [null] as unknown as NonNullable<Product["variant_options"]>,
      images: null as unknown as Product["images"],
      attributes: null as unknown as Product["attributes"],
      search_terms: null as unknown as Product["search_terms"],
    });
    expect(() => buildProductSearchText(malformed)).not.toThrow();
    expect(matchesProductSearch(malformed, "RGB")).toBe(true);
  });

  it("does not match unrelated products or require optional fields", () => {
    const mouse = makeProduct({
      id: "mouse",
      slug: "gaming-mouse",
      name: "Gaming Mouse",
      category_slug: "gaming",
      category_name: "Gaming",
      subcategory_slug: "gaming-keyboards-mice",
      subcategory_name: "Gaming Keyboards & Mice",
      search_terms: [],
      attributes: {},
      variants: [],
      variant_options: [],
      images: [],
    });
    const withoutTaxonomy = makeProduct({
      category_name: "",
      category_slug: "",
      subcategory_name: null,
      subcategory_slug: null,
      search_terms: [],
      attributes: {},
    });

    expect(matchesProductSearch(mouse, "gaming mouse")).toBe(true);
    expect(matchesProductSearch(mouse, "headset")).toBe(false);
    expect(matchesProductSearch(withoutTaxonomy, "rgb")).toBe(true);
    expect(matchesProductSearch(withoutTaxonomy, "")).toBe(true);
    expect(matchesProductSearch(withoutTaxonomy, "   ")).toBe(true);
  });

  it("normalizes case, spaces, punctuation, slugs and Unicode without losing Nigerian text", () => {
    expect(normalizeSearchText("  RGB_Wireless-Gaming_Headset X7  ")).toBe("rgb wireless gaming headset x7");
    expect(normalizeSearchText("Café ₦5,000")).toBe("cafe 5 000");
    expect(buildProductSearchText(headset)).toContain("gaming headsets");
    expect(buildProductSearchText(headset)).toContain("rgb wireless gaming headset x7");
  });

  it("handles circular attribute input without stringifying arbitrary objects", () => {
    const attributes = {} as ProductAttributes;
    const circular: Record<string, unknown> = { label: "Safe value" };
    circular.self = circular;
    attributes.specifications = circular as ProductAttributes[string];
    const product = makeProduct({ attributes });

    expect(() => buildProductSearchText(product)).not.toThrow();
    expect(matchesProductSearch(product, "safe value")).toBe(true);
  });
});

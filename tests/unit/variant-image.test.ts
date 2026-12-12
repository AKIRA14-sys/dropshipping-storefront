import { describe, expect, it } from "vitest";
import { matchColourImage } from "@/lib/variant-image";
import type { ProductImage } from "@/types/product";

function image(id: string, alt_text: string, sort_order: number): ProductImage {
  return { id, image_url: `https://cdn.example/${id}.jpg`, alt_text, sort_order };
}

describe("matchColourImage — genuine colour↔image correspondence only", () => {
  const images = [
    image("a", "Oraimo earbuds front view", 0),
    image("b", "Oraimo earbuds in Black", 1),
    image("c", "Oraimo earbuds in White", 2),
    image("d", "Oraimo earbuds packaging", 3),
  ];

  it("finds the image whose alt text names the chosen colour", () => {
    expect(matchColourImage(images, "Black", "Oraimo Earbuds")).toBe(1);
    expect(matchColourImage(images, "White", "Oraimo Earbuds")).toBe(2);
  });

  it("is case-insensitive and trims the value", () => {
    expect(matchColourImage(images, "  BLACK ", "Oraimo Earbuds")).toBe(1);
  });

  it("returns null when no image genuinely depicts the colour", () => {
    expect(matchColourImage(images, "Red", "Oraimo Earbuds")).toBeNull();
  });

  it("returns null for empty inputs", () => {
    expect(matchColourImage([], "Black", "Thing")).toBeNull();
    expect(matchColourImage(images, "", "Thing")).toBeNull();
    expect(matchColourImage(images, null, "Thing")).toBeNull();
    expect(matchColourImage(images, undefined, "Thing")).toBeNull();
  });

  it("matches whole words only — 'Red' never matches 'Reducer'", () => {
    const reducerImages = [image("r", "Reducer box", 0), image("s", "Reducer side", 1)];
    expect(matchColourImage(reducerImages, "Red", "Reducer")).toBeNull();
  });

  it("supports multi-word colour values", () => {
    const midnight = [image("m1", "Watch front", 0), image("m2", "Watch in Midnight Black finish", 1)];
    expect(matchColourImage(midnight, "Midnight Black", "Smart Watch")).toBe(1);
  });

  it("prefers the earliest sort_order among several genuine matches", () => {
    const two = [image("t1", "Shoe in Blue side view", 1), image("t2", "Shoe in Blue top view", 0)];
    expect(matchColourImage(two, "Blue", "Running Shoe")).toBe(1);
  });

  it("ignores generic shots when the product name itself carries the colour", () => {
    // Every alt text is just the product name → all generic → no switching.
    const generic = [image("g1", "Red Kettle", 0), image("g2", "Red Kettle", 1)];
    expect(matchColourImage(generic, "Red", "Red Kettle")).toBeNull();
  });

  it("still finds the specific shot among generic ones when the name carries the colour", () => {
    const mixed = [image("g1", "Red Kettle", 0), image("g2", "Red Kettle in Red close-up", 1)];
    expect(matchColourImage(mixed, "Red", "Red Kettle")).toBe(1);
  });

  it("never fabricates: images without colour words are never selected", () => {
    const plain = [image("p1", "Product photo", 0), image("p2", "Product lifestyle", 1)];
    expect(matchColourImage(plain, "Green", "Plain Thing")).toBeNull();
  });
});

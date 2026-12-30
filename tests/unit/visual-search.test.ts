import { describe, expect, it } from "vitest";
import {
  dHash,
  greyGridFromRgba,
  hammingDistance,
  MATCH_THRESHOLD,
  rankVisualMatches,
} from "@/lib/visual-search";
import { productPathFromQrPayload } from "@/lib/qr-payload";

// Build a 9x8 RGBA grid from a function of (x, y) returning greyscale 0-255.
function grid(fn: (x: number, y: number) => number) {
  const data: number[] = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) {
      const v = fn(x, y);
      data.push(v, v, v, 255);
    }
  }
  return greyGridFromRgba(data);
}

describe("difference hash", () => {
  it("returns 16 hex characters", () => {
    expect(dHash(grid((x) => x * 28))).toMatch(/^[0-9a-f]{16}$/);
  });

  it("gives identical hashes for brightness-shifted copies (same structure)", () => {
    const base = grid((x, y) => (x * 17 + y * 9) % 256);
    const brighter = grid((x, y) => Math.min(255, ((x * 17 + y * 9) % 256) + 20));
    expect(hammingDistance(dHash(base), dHash(brighter))).toBe(0);
  });

  it("separates clearly different images", () => {
    // Left-to-right gradient vs top-to-bottom gradient: every comparison differs.
    const across = grid((x) => 255 - x * 28);
    const down = grid((_x, y) => 255 - y * 30);
    expect(hammingDistance(dHash(across), dHash(down))).toBeGreaterThan(MATCH_THRESHOLD);
  });
});

describe("hamming distance and ranking", () => {
  it("counts differing bits", () => {
    expect(hammingDistance("0000000000000000", "ffffffffffffffff")).toBe(64);
    expect(hammingDistance("0000000000000001", "0000000000000000")).toBe(1);
  });

  it("rejects malformed hashes", () => {
    expect(() => hammingDistance("zz", "00")).toThrow();
  });

  it("returns only close matches, nearest first", () => {
    const query = "0000000000000000";
    const ranked = rankVisualMatches(query, [
      { id: "far", hash: "ffffffffffffffff" },
      { id: "near", hash: "0000000000000001" },
      { id: "mid", hash: "000000000000000f" },
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["near", "mid"]);
  });

  it("caps the number of results", () => {
    const candidates = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, hash: "0000000000000000" }));
    expect(rankVisualMatches("0000000000000000", candidates, 5)).toHaveLength(5);
  });
});

describe("QR payload routing", () => {
  const origin = "https://shop.example.com";

  it("accepts this store's product URL", () => {
    expect(productPathFromQrPayload("https://shop.example.com/products/camera-pro", origin)).toBe(
      "/products/camera-pro",
    );
  });

  it("accepts a bare product slug", () => {
    expect(productPathFromQrPayload("camera-pro", origin)).toBe("/products/camera-pro");
  });

  it("refuses another site's URL, even if the path looks right", () => {
    expect(productPathFromQrPayload("https://evil.example.net/products/camera-pro", origin)).toBeNull();
  });

  it("refuses non-product pages and injected paths", () => {
    expect(productPathFromQrPayload("https://shop.example.com/cart", origin)).toBeNull();
    expect(productPathFromQrPayload("https://shop.example.com/products/../admin", origin)).toBeNull();
    expect(productPathFromQrPayload("javascript:alert(1)", origin)).toBeNull();
    expect(productPathFromQrPayload("camera pro; drop", origin)).toBeNull();
    expect(productPathFromQrPayload("", origin)).toBeNull();
  });
});

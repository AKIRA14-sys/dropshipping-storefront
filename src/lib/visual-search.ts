/**
 * On-device visual matching for "search with photo". Uses a 64-bit difference hash
 * (dHash): the image is reduced to 9x8 greyscale and each pixel is compared with its
 * right-hand neighbour. Similar photos give hashes with a small Hamming distance.
 *
 * This is a practical first version, not a learned model. It matches framing, colour
 * and layout well, and it is weak against large changes in angle or lighting. The
 * server is not involved: the uploaded photo never leaves the device.
 */

export const DHASH_BITS = 64;
/** Maximum Hamming distance (out of 64) that still counts as a visual match. */
export const MATCH_THRESHOLD = 18;

/** Greyscale pixel grid, row-major, as produced from canvas getImageData. */
export interface GreyGrid {
  width: 9;
  height: 8;
  pixels: number[]; // 72 values, 0-255
}

/** Convert RGBA canvas data (already resampled to 9x8) to a greyscale grid. */
export function greyGridFromRgba(data: Uint8ClampedArray | number[]): GreyGrid {
  const pixels: number[] = [];
  for (let i = 0; i + 3 < data.length && pixels.length < 72; i += 4) {
    pixels.push(Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]));
  }
  if (pixels.length !== 72) throw new Error("Expected a 9x8 pixel grid");
  return { width: 9, height: 8, pixels };
}

/** dHash as a 16-character hex string. */
export function dHash(grid: GreyGrid): string {
  let bits = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = grid.pixels[row * 9 + col];
      const right = grid.pixels[row * 9 + col + 1];
      bits += left > right ? "1" : "0";
    }
  }
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) {
    throw new Error("Hashes must be equal-length hex strings");
  }
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

export interface HashedProduct {
  id: string;
  hash: string;
}

/** Rank catalogue products by similarity to the query hash; keep only close matches. */
export function rankVisualMatches(
  queryHash: string,
  candidates: HashedProduct[],
  limit = 12,
  threshold = MATCH_THRESHOLD,
): { id: string; distance: number }[] {
  return candidates
    .map((candidate) => ({ id: candidate.id, distance: hammingDistance(queryHash, candidate.hash) }))
    .filter((entry) => entry.distance <= threshold)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
}

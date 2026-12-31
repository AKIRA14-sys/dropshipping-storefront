/**
 * Validation for customer photo uploads to the visual search endpoint.
 *
 * Trust rules: the browser's file name and MIME type are ignored. The format is decided
 * from the file's own leading bytes, and the size limit is enforced on the real byte
 * length. Nothing here fetches a URL supplied by the customer.
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export type UploadImageType = "jpeg" | "png" | "webp";

export const UPLOAD_MIME: Record<UploadImageType, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Identify the image format from its magic bytes. Returns null for anything else. */
export function detectImageType(bytes: Uint8Array): UploadImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

export type UploadCheck =
  { ok: true; type: UploadImageType; bytes: number } | { ok: false; status: 400 | 413; reason: string };

export function checkUpload(bytes: Uint8Array): UploadCheck {
  if (bytes.length === 0) return { ok: false, status: 400, reason: "The photo is empty." };
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return { ok: false, status: 413, reason: "The photo is too large. Please use one under 5 MB." };
  }
  const type = detectImageType(bytes);
  if (!type) return { ok: false, status: 400, reason: "Please upload a JPEG, PNG or WebP photo." };
  return { ok: true, type, bytes: bytes.length };
}

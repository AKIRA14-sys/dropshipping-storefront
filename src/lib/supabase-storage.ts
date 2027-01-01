/**
 * Read-only access to product images in Supabase Storage for the visual search pipeline.
 *
 * Only public-object URLs on the project's own Supabase host are fetched. Redirects are refused,
 * the download is time-limited and size-limited, and the format is decided from the file's own
 * bytes, never from a header or file name. No service-role key is used here: public objects
 * need none.
 */

import { detectImageType, type UploadImageType } from "@/lib/visual-upload";

export const STORAGE_PUBLIC_PREFIX = "/storage/v1/object/public/";
export const STORAGE_FETCH_TIMEOUT_MS = 3_000;
export const STORAGE_MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export interface StorageImage {
  bytes: Uint8Array;
  type: UploadImageType;
}

/** True only for https URLs on the project's Supabase host under the public object path. */
export function isPublicStorageUrl(url: string, supabaseUrl: string): boolean {
  try {
    const target = new URL(url);
    const base = new URL(supabaseUrl);
    return (
      target.protocol === "https:" &&
      target.hostname === base.hostname &&
      target.port === base.port &&
      target.username === "" &&
      target.password === "" &&
      target.pathname.startsWith(STORAGE_PUBLIC_PREFIX) &&
      !target.pathname.split("/").includes("..")
    );
  } catch {
    return false;
  }
}

export interface FetchStorageOptions {
  supabaseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * Download one public product image. Returns null on any failure: wrong host, non-200,
 * redirect, timeout, oversize body, or bytes that are not JPEG, PNG or WebP.
 */
export async function fetchStorageImage(
  url: string,
  options: FetchStorageOptions,
): Promise<StorageImage | null> {
  if (!options.supabaseUrl || !isPublicStorageUrl(url, options.supabaseUrl)) return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? STORAGE_MAX_IMAGE_BYTES;
  try {
    const response = await fetchImpl(url, {
      redirect: "error",
      cache: "force-cache",
      signal: AbortSignal.timeout(options.timeoutMs ?? STORAGE_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) return null;
    const type = detectImageType(bytes);
    return type ? { bytes, type } : null;
  } catch {
    return null;
  }
}

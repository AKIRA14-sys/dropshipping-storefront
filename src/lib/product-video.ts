/**
 * Product demonstration videos. Only a served https file on the same Supabase public
 * storage host as product images is accepted, and only .mp4 or .webm. The MIME type is
 * derived from the file extension, never claimed for a different format.
 */

export const PRODUCT_VIDEO_MIME: Record<"mp4" | "webm", string> = {
  mp4: "video/mp4",
  webm: "video/webm",
};

/** Same-host check used for images too: https, Supabase host, public storage path. */
export function isAllowedPublicMediaUrl(
  url: unknown,
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
): url is string {
  if (typeof url !== "string" || !url.trim() || !supabaseUrl.trim()) return false;
  try {
    const target = new URL(url.trim());
    const base = new URL(supabaseUrl.trim());
    return (
      target.protocol === "https:" &&
      target.hostname === base.hostname &&
      target.pathname.startsWith("/storage/v1/object/public/") &&
      target.username === "" &&
      target.password === ""
    );
  } catch {
    return false;
  }
}

/** Returns the MIME type for a supported video file, or null for anything else. */
export function productVideoMime(url: string): string | null {
  try {
    const path = new URL(url).pathname.toLowerCase();
    if (path.endsWith(".mp4")) return PRODUCT_VIDEO_MIME.mp4;
    if (path.endsWith(".webm")) return PRODUCT_VIDEO_MIME.webm;
    return null;
  } catch {
    return null;
  }
}

/**
 * Sanitise the video fields of a raw row. A video is exposed only when Admin has approved
 * it AND the URL passes the host and format checks. Anything else yields null, so a bad
 * or unapproved video can never break the product page.
 */
export function readProductVideoFields(
  row: Record<string, unknown>,
  supabaseUrl?: string,
): {
  product_video_url: string | null;
  product_video_poster_url: string | null;
  product_video_title: string | null;
} {
  const empty = { product_video_url: null, product_video_poster_url: null, product_video_title: null };
  if (row.product_video_approved !== true) return empty;
  const url = typeof row.product_video_url === "string" ? row.product_video_url.trim() : "";
  if (!isAllowedPublicMediaUrl(url, supabaseUrl) || !productVideoMime(url)) return empty;
  const poster =
    typeof row.product_video_poster_url === "string" &&
    isAllowedPublicMediaUrl(row.product_video_poster_url, supabaseUrl)
      ? row.product_video_poster_url.trim()
      : null;
  const title =
    typeof row.product_video_title === "string" && row.product_video_title.trim()
      ? row.product_video_title.trim().slice(0, 160)
      : null;
  return { product_video_url: url, product_video_poster_url: poster, product_video_title: title };
}

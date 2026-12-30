/**
 * Decide where a scanned QR code should go. Only this store's product pages count.
 * Accepted: a same-origin product URL (/products/<slug>) or a bare product slug.
 * Anything else is refused, so a random QR code can never send the shopper off-site.
 */

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function productPathFromQrPayload(payload: string, storeOrigin: string): string | null {
  const text = payload.trim();
  if (!text || text.length > 500) return null;

  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.origin !== storeOrigin) return null;
    const match = url.pathname.match(/^\/products\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
    return match ? `/products/${match[1]}` : null;
  }

  const slug = text.replace(/^\/?products\//, "");
  return SLUG.test(slug) ? `/products/${slug}` : null;
}

import type { Product } from "@/types/product";
import { getSiteUrl, hasConfiguredSiteUrl } from "@/lib/supabase/client";

export function canonicalUrl(path: string): string {
  try {
    return new URL(path).toString();
  } catch {
    return new URL(path.startsWith("/") ? path : `/${path}`, getSiteUrl()).toString();
  }
}

function publicImageUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return hasConfiguredSiteUrl() ? canonicalUrl(value) : null;
  }
}

export function productJsonLd(product: Product) {
  const images = product.images
    .map((image) => publicImageUrl(image.image_url))
    .filter((url): url is string => Boolean(url));
  const variantPrices = product.variants.map((variant) => variant.price_ngn ?? product.price_ngn);
  const prices = variantPrices.length ? variantPrices : [product.price_ngn];
  const availability = product.variants.length
    ? product.variants.some((variant) => variant.stock_quantity > 0)
    : product.stock_quantity > 0;
  const sharedOffer = {
    priceCurrency: product.currency_code,
    availability: availability ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    ...(hasConfiguredSiteUrl() ? { url: canonicalUrl(`/products/${product.slug}`) } : {}),
  };
  const offers = product.variants.length
    ? {
        "@type": "AggregateOffer",
        ...sharedOffer,
        lowPrice: Math.min(...prices),
        highPrice: Math.max(...prices),
        offerCount: product.variants.length,
      }
    : { "@type": "Offer", ...sharedOffer, price: product.price_ngn };
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description,
    ...(product.brand ? { brand: { "@type": "Brand", name: product.brand } } : {}),
    ...(images.length ? { image: images } : {}),
    offers,
  };
}

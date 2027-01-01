import { readProblemSolvingFields } from "@/lib/problem-solving";
import { readProductVideoFields } from "@/lib/product-video";
import { kebabCaseCategorySlug } from "@/data/categories";
import { isInvalidPreorderRow, readPreorderInfoFromRow } from "@/lib/preorder-contract";
import type {
  Product,
  ProductAttributes,
  ProductImage,
  ProductVariant,
  ProductVariantOption,
} from "@/types/product";

function isGeneratedCardImageUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    return /-nextvo-card\.(?:jpe?g|png|webp|avif)$/i.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

function productImagePairKey(value: string): string | null {
  try {
    return (
      new URL(value).pathname.match(/^(.*)-(?:original|nextvo-card)\.(?:jpe?g|png|webp|avif)$/i)?.[1] ?? null
    );
  } catch {
    return null;
  }
}

function firstRelation<T>(value: T | T[] | null | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : (value ?? undefined);
}

function categoryNameFromSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function hideProduct(row: Record<string, unknown>, reason: string): null {
  const id = typeof row.id === "string" ? row.id : String(row.id ?? "unknown");
  const slug = typeof row.slug === "string" ? row.slug : "unknown";
  console.warn(`[catalog] product ${id} (${slug}) hidden: ${reason}`);
  return null;
}

const normalizedSlugNotices = new Set<string>();

interface RawCategoryRelation {
  slug?: unknown;
  name?: unknown;
  active?: unknown;
}

interface RawProductImageRow {
  id?: unknown;
  image_url?: unknown;
  alt_text?: unknown;
  sort_order?: unknown;
}

interface RawVariantOptionRow {
  option_key?: unknown;
  option_label?: unknown;
  display_as?: unknown;
  display_order?: unknown;
  is_required?: unknown;
  option_values?: unknown;
  active?: unknown;
}

interface RawProductVariantRow {
  id?: unknown;
  label?: unknown;
  sku?: unknown;
  options?: unknown;
  price_ngn?: unknown;
  stock_quantity?: unknown;
  active?: unknown;
}

export function mapProduct(
  row: Record<string, unknown>,
  opts?: { variantsUnverified?: boolean },
): Product | null {
  // Queries already enforce active = true. Keep a second boundary check so a
  // malformed/fallback response can never turn an explicitly inactive row into
  // a storefront result. Older fixtures omit active; only an explicit false is
  // a visibility failure.
  if (row.active === false) return hideProduct(row, "product is inactive");

  const category = firstRelation(
    row.categories as RawCategoryRelation | RawCategoryRelation[] | null | undefined,
  );
  if (!category) return hideProduct(row, "category relation missing");
  if (category.active !== true) return hideProduct(row, "category is inactive");
  if (typeof row.slug !== "string" || typeof row.name !== "string") {
    return hideProduct(row, "product slug or name is invalid");
  }

  // The database no longer constrains category slug format, so imperfect but
  // recoverable slugs are normalized instead of silently hiding the product.
  const categorySlugSource = typeof category.slug === "string" ? category.slug : "";
  const categoryNameSource = typeof category.name === "string" ? category.name : "";
  const categorySlug = kebabCaseCategorySlug(categorySlugSource) || kebabCaseCategorySlug(categoryNameSource);
  if (!categorySlug) return hideProduct(row, "category slug cannot be normalized");
  if (
    categorySlugSource &&
    categorySlug !== categorySlugSource &&
    !normalizedSlugNotices.has(categorySlugSource)
  ) {
    normalizedSlugNotices.add(categorySlugSource);
    console.warn(
      `[catalog] category slug "${categorySlugSource}" normalized to "${categorySlug}" for storefront display`,
    );
  }
  const categoryName = categoryNameSource.trim() ? categoryNameSource : categoryNameFromSlug(categorySlug);

  const productName = row.name;
  const rawImages = Array.isArray(row.product_images) ? (row.product_images as RawProductImageRow[]) : [];
  const storedImages: ProductImage[] = rawImages
    .filter(
      (image): image is RawProductImageRow & { image_url: string } =>
        typeof image?.image_url === "string" && image.image_url.length > 0,
    )
    .map((image) => ({
      id: String(image.id ?? ""),
      image_url: image.image_url,
      alt_text: typeof image.alt_text === "string" && image.alt_text ? image.alt_text : productName,
      sort_order: Number(image.sort_order ?? 0),
    }))
    .sort((a, b) => a.sort_order - b.sort_order);

  const cardImagesByKey = new Map<string, string>();
  for (const image of storedImages) {
    if (!isGeneratedCardImageUrl(image.image_url)) continue;
    const key = productImagePairKey(image.image_url);
    if (key) cardImagesByKey.set(key, image.image_url);
  }

  const images: ProductImage[] = storedImages
    .filter((image) => !isGeneratedCardImageUrl(image.image_url))
    .map((image) => {
      const key = productImagePairKey(image.image_url);
      return { ...image, card_image_url: key ? (cardImagesByKey.get(key) ?? null) : null };
    });

  const rowImageUrl = typeof row.image_url === "string" && row.image_url ? row.image_url : null;
  const requestedCardImageUrl = isGeneratedCardImageUrl(rowImageUrl) ? rowImageUrl : null;
  const cardSourceImage = requestedCardImageUrl
    ? images.find((image) => image.card_image_url === requestedCardImageUrl)
    : undefined;
  const imageUrl = requestedCardImageUrl
    ? cardSourceImage?.image_url || images[0]?.image_url || null
    : rowImageUrl || images[0]?.image_url || null;

  const primaryImage = imageUrl
    ? (images.find((image) => image.image_url === imageUrl) ?? {
        id: `primary-${String(row.id)}`,
        image_url: imageUrl,
        card_image_url: imageUrl,
        alt_text: productName,
        sort_order: 0,
      })
    : null;
  const cardImageUrl = requestedCardImageUrl || primaryImage?.card_image_url || null;
  const displayImages = primaryImage
    ? [primaryImage, ...images.filter((image) => image.image_url !== imageUrl)]
    : images;

  const rawSubcategory = firstRelation(
    row.subcategories as RawCategoryRelation | RawCategoryRelation[] | null | undefined,
  );
  const subcategory = rawSubcategory?.active === true ? rawSubcategory : undefined;

  const rawVariants = Array.isArray(row.product_variants)
    ? (row.product_variants as RawProductVariantRow[])
    : [];
  const variants: ProductVariant[] = rawVariants
    .filter((variant) => variant?.active === true)
    .map((variant) => {
      const rawOptions =
        variant.options && typeof variant.options === "object" && !Array.isArray(variant.options)
          ? (variant.options as Record<string, unknown>)
          : {};
      const options: Record<string, string> = {};
      for (const [optKey, optValue] of Object.entries(rawOptions)) {
        if (optValue !== null && optValue !== undefined && String(optValue).trim()) {
          options[optKey] = String(optValue);
        }
      }
      return {
        id: String(variant.id ?? ""),
        label: typeof variant.label === "string" ? variant.label : "",
        sku: typeof variant.sku === "string" ? variant.sku : null,
        options,
        price_ngn:
          variant.price_ngn === null || variant.price_ngn === undefined ? null : Number(variant.price_ngn),
        stock_quantity: Number(variant.stock_quantity ?? 0),
      };
    });

  const rawVariantOptions = Array.isArray(row.product_variant_options)
    ? (row.product_variant_options as RawVariantOptionRow[])
    : [];
  const variantOptions: ProductVariantOption[] = rawVariantOptions
    .filter((option) => option && option.active !== false)
    .map((option) => ({
      option_key: String(option.option_key ?? "")
        .trim()
        .toLowerCase(),
      option_label: String(option.option_label ?? "").trim(),
      display_as: (option.display_as === "swatch" ? "swatch" : "text") as ProductVariantOption["display_as"],
      display_order: Number(option.display_order ?? 0),
      is_required: option.is_required !== false,
      option_values: Array.isArray(option.option_values)
        ? option.option_values.map((value) => String(value ?? "").trim()).filter(Boolean)
        : [],
    }))
    .filter((option) => option.option_key && option.option_label)
    .sort((a, b) => a.display_order - b.display_order);

  const rawAttributes =
    row.attributes && typeof row.attributes === "object" && !Array.isArray(row.attributes)
      ? (row.attributes as ProductAttributes)
      : {};
  const rawSearchTerms = Array.isArray(row.search_terms)
    ? row.search_terms.filter((term): term is string => typeof term === "string")
    : [];

  const fulfilment = readPreorderInfoFromRow(row);
  const problemSolving = readProblemSolvingFields(row);
  const video = readProductVideoFields(row);
  if (isInvalidPreorderRow(row)) {
    return hideProduct(row, "pre-order configuration is invalid");
  }

  return {
    id: String(row.id),
    slug: row.slug,
    name: productName,
    description: typeof row.description === "string" ? row.description : "",
    brand: typeof row.brand === "string" ? row.brand : null,
    price_ngn: Number(row.price_ngn),
    compare_at_price_ngn:
      row.compare_at_price_ngn === null || row.compare_at_price_ngn === undefined
        ? null
        : Number(row.compare_at_price_ngn),
    currency_code: String(row.currency_code || "NGN").toUpperCase(),
    category_id: String(row.category_id),
    category_slug: categorySlug,
    category_name: categoryName,
    subcategory_id: row.subcategory_id ? String(row.subcategory_id) : null,
    subcategory_slug: typeof subcategory?.slug === "string" ? subcategory.slug : null,
    subcategory_name: typeof subcategory?.name === "string" ? subcategory.name : null,
    image_url: imageUrl,
    card_image_url: cardImageUrl,
    images: displayImages,
    variants,
    variant_options: variantOptions,
    ...(opts?.variantsUnverified ? { variantsUnverified: true } : {}),
    // The mapper is the only place raw fulfilment rows become Product data.
    fulfilment,
    ...problemSolving,
    ...video,
    attributes: rawAttributes,
    search_terms: rawSearchTerms,
    featured: row.featured === true,
    is_new_arrival: row.is_new_arrival === true,
    stock_quantity: Number(row.stock_quantity ?? 0),
    created_at: typeof row.created_at === "string" ? row.created_at : new Date(0).toISOString(),
  };
}

/**
 * Problem-Solving Finds: a discovery classification that sits ALONGSIDE the normal
 * category tree. A product keeps its category and subcategory; being marked here only
 * adds it to the Problem-Solving collection. Nothing here duplicates product records.
 *
 * Database contract (owned by the Admin repository, see docs/problem-solving-contract.md):
 *   products.is_problem_solving boolean
 *   products.problem_solving_subcategory_slug text   (one of the slugs below)
 */

export const PROBLEM_SOLVING_TITLE = "Problem-Solving Finds";
export const PROBLEM_SOLVING_SUBTITLE = "Clever products. Everyday problems. Smarter solutions.";

export const PROBLEM_SOLVING_SUBCATEGORIES = [
  { slug: "personal-care-solutions", name: "Personal Care Solutions" },
  { slug: "kitchen-food-solutions", name: "Kitchen & Food Solutions" },
  { slug: "home-cleaning-solutions", name: "Home & Cleaning Solutions" },
  { slug: "smart-tech-solutions", name: "Smart Tech Solutions" },
  { slug: "daily-convenience", name: "Daily Convenience" },
  { slug: "travel-outdoor-solutions", name: "Travel & Outdoor Solutions" },
] as const;

export type ProblemSolvingSubcategorySlug = (typeof PROBLEM_SOLVING_SUBCATEGORIES)[number]["slug"];

const SUBCATEGORY_BY_SLUG = new Map<string, string>(
  PROBLEM_SOLVING_SUBCATEGORIES.map((entry) => [entry.slug, entry.name]),
);

/**
 * Resolve a stored slug to its known label. Unknown or malformed slugs return null so a
 * product is never shown under a subcategory the storefront does not recognise.
 */
export function problemSolvingSubcategoryName(slug: unknown): string | null {
  if (typeof slug !== "string") return null;
  return SUBCATEGORY_BY_SLUG.get(slug.trim().toLowerCase()) ?? null;
}

/** Normalise a `?sub=` query value to a known slug, or null for "all". */
export function parseProblemSolvingSubcategory(value: unknown): ProblemSolvingSubcategorySlug | null {
  if (typeof value !== "string") return null;
  const slug = value.trim().toLowerCase();
  return SUBCATEGORY_BY_SLUG.has(slug) ? (slug as ProblemSolvingSubcategorySlug) : null;
}

/** Strict check: only an explicit boolean true is a Problem-Solving product. */
export function isProblemSolvingProduct(product: { is_problem_solving?: boolean | null }): boolean {
  return product.is_problem_solving === true;
}

/** Read the classification from a raw row. Missing or non-boolean values are "not marked". */
export function readProblemSolvingFields(row: Record<string, unknown>): {
  is_problem_solving: boolean;
  problem_solving_subcategory_slug: ProblemSolvingSubcategorySlug | null;
  problem_solving_subcategory_name: string | null;
} {
  const isMarked = row.is_problem_solving === true;
  const name = isMarked ? problemSolvingSubcategoryName(row.problem_solving_subcategory_slug) : null;
  const slug = name
    ? (String(row.problem_solving_subcategory_slug).trim().toLowerCase() as ProblemSolvingSubcategorySlug)
    : null;
  return {
    is_problem_solving: isMarked,
    problem_solving_subcategory_slug: slug,
    problem_solving_subcategory_name: name,
  };
}

/** Collection filter. Works on already-mapped products; never widens the set. */
export function filterProblemSolvingProducts<
  T extends { is_problem_solving?: boolean | null; problem_solving_subcategory_slug?: string | null },
>(products: T[], subcategorySlug: ProblemSolvingSubcategorySlug | null = null): T[] {
  return products.filter(
    (product) =>
      isProblemSolvingProduct(product) &&
      (subcategorySlug === null || product.problem_solving_subcategory_slug === subcategorySlug),
  );
}

export function problemSolvingHref(subcategorySlug: ProblemSolvingSubcategorySlug | null = null): string {
  return subcategorySlug ? `/problem-solving?sub=${subcategorySlug}` : "/problem-solving";
}

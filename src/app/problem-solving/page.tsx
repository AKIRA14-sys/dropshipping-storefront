import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { getProblemSolvingFinds } from "@/lib/products";
import {
  PROBLEM_SOLVING_SUBCATEGORIES,
  PROBLEM_SOLVING_SUBTITLE,
  PROBLEM_SOLVING_TITLE,
  parseProblemSolvingSubcategory,
  problemSolvingHref,
} from "@/lib/problem-solving";
import { ProductGrid } from "@/components/products/ProductGrid";

type SearchParams = Promise<{ sub?: string }>;

export const metadata: Metadata = {
  title: PROBLEM_SOLVING_TITLE,
  description: PROBLEM_SOLVING_SUBTITLE,
};

export default async function ProblemSolvingPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const subcategory = parseProblemSolvingSubcategory(params.sub);
  const result = await getProblemSolvingFinds({ limit: 96, subcategorySlug: subcategory }).catch(() => ({
    products: [],
    error: true,
  }));
  const activeName = subcategory
    ? PROBLEM_SOLVING_SUBCATEGORIES.find((entry) => entry.slug === subcategory)?.name
    : null;

  return (
    <section className="section-wrap page-section collection-page">
      <div className="page-intro">
        <div>
          <span className="eyebrow">DISCOVERY</span>
          <h1>{PROBLEM_SOLVING_TITLE}.</h1>
          <p>{PROBLEM_SOLVING_SUBTITLE}</p>
          <p>
            Only products the store has marked as problem-solving appear here. Each keeps its normal category
            too.
          </p>
        </div>
      </div>

      <nav aria-label="Problem-Solving subcategories">
        <ul className="ps-filter-chips">
          <li>
            <Link href={problemSolvingHref(null)} aria-current={subcategory === null ? "page" : undefined}>
              All Problem-Solving Finds
            </Link>
          </li>
          {PROBLEM_SOLVING_SUBCATEGORIES.map((entry) => (
            <li key={entry.slug}>
              <Link
                href={problemSolvingHref(entry.slug)}
                aria-current={subcategory === entry.slug ? "page" : undefined}
              >
                {entry.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {result.error ? (
        <div className="empty-state" role="status">
          <h2>Problem-Solving Finds are not available right now.</h2>
          <p>We could not load this collection. Please try again shortly or browse the shop.</p>
          <Link href="/shop" className="button button-outline">
            Browse the catalog <ArrowRight size={15} />
          </Link>
        </div>
      ) : result.products.length ? (
        <>
          {activeName && <p className="ps-classification-line">Showing {activeName}</p>}
          <ProductGrid products={result.products} />
        </>
      ) : (
        <div className="empty-state">
          <h2>{activeName ? `No ${activeName} products yet.` : "No Problem-Solving Finds yet."}</h2>
          <p>Check back when the store adds its next solution.</p>
          <Link href="/shop" className="button button-outline">
            Browse the catalog <ArrowRight size={15} />
          </Link>
        </div>
      )}
    </section>
  );
}

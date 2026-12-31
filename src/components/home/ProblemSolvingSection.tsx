import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { Product } from "@/types/product";
import { PROBLEM_SOLVING_SUBTITLE, PROBLEM_SOLVING_TITLE, problemSolvingHref } from "@/lib/problem-solving";
import { ProductGrid } from "@/components/products/ProductGrid";

/**
 * Homepage discovery block. It receives only the products already filtered in the
 * database (is_problem_solving = true, active, capped), so it never loads the catalogue.
 */
export function ProblemSolvingSection({ products, error }: { products: Product[]; error: boolean }) {
  // A failed or not-yet-migrated classification must not put a failure message in front of
  // every shopper on the homepage. The dedicated collection page reports the state instead.
  if (error) return null;
  return (
    <section className="collection-section section-wrap" aria-labelledby="problem-solving-heading">
      <div className="collection-retail-shell">
        <div className="section-heading">
          <div>
            <span className="eyebrow">{PROBLEM_SOLVING_SUBTITLE}</span>
            <h2 id="problem-solving-heading">{PROBLEM_SOLVING_TITLE}</h2>
          </div>
          <Link href={problemSolvingHref(null)} className="text-link">
            Explore all Problem-Solving Finds <ArrowRight size={15} />
          </Link>
        </div>
        {products.length ? (
          <ProductGrid products={products} />
        ) : (
          <div className="empty-state" role="status">
            <h3>No Problem-Solving Finds yet.</h3>
            <p>New solutions appear here as the store adds them.</p>
            <Link href="/shop" className="button button-outline">
              Browse the catalog <ArrowRight size={15} />
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}

import Link from "next/link";
import { ArrowRight, BadgeCheck, Flame, Layers, ShieldCheck, Sparkles, Truck } from "lucide-react";
import type { Category } from "@/types/category";
import type { Product } from "@/types/product";
import type { CatalogState } from "@/lib/products";
import { ProductGrid } from "@/components/products/ProductGrid";
import { CatalogEmptyState } from "@/components/products/CatalogEmptyState";
import { CategoryArtwork } from "@/components/categories/CategoryArtwork";

export function Hero({
  products,
  categories,
  catalogState,
  spotlightLabel,
}: {
  products: Product[];
  categories: Category[];
  catalogState: CatalogState;
  spotlightLabel: string;
}) {
  const featuredVisualCategories = [
    ...categories.filter((cat) => Boolean(cat.image_url)),
    ...categories.filter((cat) => !cat.image_url),
  ].slice(0, 4);

  return (
    <section className="app-home-hero section-wrap" aria-labelledby="home-hero-title">
      <div className="retail-hero-bento">
        <div className="retail-hero-main">
          <div className="retail-hero-copy">
            <span className="retail-badge-pill">
              <Sparkles size={13} aria-hidden="true" /> NEXTVO ONLINE STORE · {categories.length || 14}{" "}
              DEPARTMENTS
            </span>
            <h1 id="home-hero-title">Tech, fashion, home & everyday essentials — all in one store.</h1>
            <p>
              Shop curated departments with transparent NGN pricing, statewide delivery rates calculated at
              checkout, and verified Paystack payment protection.
            </p>
            <div className="home-hero-actions">
              <Link className="button button-dark retail-cta-primary" href="/shop">
                Shop All Products <ArrowRight size={16} />
              </Link>
              <Link className="button button-outline retail-cta-secondary" href="/explore">
                Browse Categories
              </Link>
            </div>
            {categories.length > 0 && (
              <div className="retail-hero-tags" aria-label="Popular departments">
                {categories.slice(0, 5).map((cat) => (
                  <Link key={cat.slug} href={`/categories/${cat.slug}`} className="retail-mini-tag">
                    {cat.name.split(",")[0]}
                  </Link>
                ))}
              </div>
            )}
          </div>

          {featuredVisualCategories.length > 0 && (
            <div className="retail-hero-mosaic" aria-label="Featured departments">
              {featuredVisualCategories.map((category) => (
                <Link
                  key={category.slug}
                  href={`/categories/${category.slug}`}
                  className="retail-mosaic-card"
                >
                  <CategoryArtwork category={category} sizes="(max-width: 760px) 44vw, 18vw" />
                  <span className="retail-mosaic-label">{category.name}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="retail-hero-side">
          <Link href="/offers" className="retail-side-promo retail-side-promo-deals">
            <div>
              <span className="retail-promo-kicker">
                <Flame size={13} aria-hidden="true" /> DEALS & MARKDOWNS
              </span>
              <h2>Save on verified store offers</h2>
              <p>Shop current markdowns with side-by-side original and sale prices.</p>
            </div>
            <span className="retail-promo-cta">
              Shop Deals <ArrowRight size={15} />
            </span>
          </Link>

          <Link href="/new-arrivals" className="retail-side-promo retail-side-promo-new">
            <div>
              <span className="retail-promo-kicker">
                <Sparkles size={13} aria-hidden="true" /> JUST DROPPED
              </span>
              <h2>Explore new arrivals</h2>
              <p>Fresh additions across electronics, fashion, beauty, gaming & home living.</p>
            </div>
            <span className="retail-promo-cta">
              See What’s New <ArrowRight size={15} />
            </span>
          </Link>
        </div>
      </div>

      <div className="retail-trust-strip" aria-label="Shopping highlights">
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <ShieldCheck size={20} />
          </span>
          <div>
            <strong>Secure Paystack Checkout</strong>
            <span>Pay with Card, Bank Transfer or USSD</span>
          </div>
        </div>
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <Truck size={20} />
          </span>
          <div>
            <strong>Nationwide Delivery</strong>
            <span>Instant state-by-state shipping quotes</span>
          </div>
        </div>
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <Layers size={20} />
          </span>
          <div>
            <strong>{categories.length || 14} Curated Departments</strong>
            <span>Phones, laptops, fashion, appliances & more</span>
          </div>
        </div>
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <BadgeCheck size={20} />
          </span>
          <div>
            <strong>Protected Buyer Account</strong>
            <span>Saved addresses, wishlist & order tracking</span>
          </div>
        </div>
      </div>

      <div className="home-spotlight-panel">
        <div className="home-spotlight-heading">
          <div>
            <span className="eyebrow">{products.length ? spotlightLabel : "FEATURED SHOWCASE"}</span>
            <h2>{products.length ? "Trending right now" : "Featured store picks"}</h2>
          </div>
          <div className="spotlight-heading-actions">
            {products.length > 0 && (
              <span className="spotlight-live-indicator">
                <i /> In stock & ready
              </span>
            )}
            <Link href="/shop" className="text-link">
              View all products <ArrowRight size={15} />
            </Link>
          </div>
        </div>
        {products.length ? (
          <ProductGrid products={products.slice(0, 8)} className="spotlight-rail" />
        ) : (
          <CatalogEmptyState state={catalogState} compact />
        )}
      </div>
    </section>
  );
}

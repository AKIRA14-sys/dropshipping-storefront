import Link from "next/link";
import { ArrowRight, Flame, QrCode, RotateCcw, ShieldCheck, Sparkles, Truck } from "lucide-react";
import type { Category } from "@/types/category";
import type { Product } from "@/types/product";
import type { StoreSettings } from "@/types/store-settings";
import type { CatalogState } from "@/lib/products";
import { ProductGrid } from "@/components/products/ProductGrid";
import { CatalogEmptyState, CatalogErrorState } from "@/components/products/CatalogEmptyState";
import { CategoryArtwork } from "@/components/categories/CategoryArtwork";
import { HeroCarousel, type HeroSlide } from "@/components/home/HeroCarousel";

export function Hero({
  products,
  categories,
  catalogState,
  spotlightState,
  spotlightLabel,
  settings,
}: {
  products: Product[];
  categories: Category[];
  catalogState: CatalogState;
  /** Featured/best-seller streams, independent of the full catalogue request. */
  spotlightState?: CatalogState;
  spotlightLabel: string;
  settings: StoreSettings;
}) {
  const resolvedSpotlightState = spotlightState ?? catalogState;
  const featuredVisualCategories = [
    ...categories.filter((cat) => Boolean(cat.image_url)),
    ...categories.filter((cat) => !cat.image_url),
  ].slice(0, 4);

  const paymentLine = settings.podEnabled
    ? ", your choice of Pay Now or Pay on Delivery."
    : ", with secure Paystack checkout.";
  // Mobile slides reuse the desktop copy. Desktop keeps the bento; CSS shows one or the other.
  const slides: HeroSlide[] = [
    {
      id: "shop",
      eyebrow: "NEXTVO IBADAN & NATIONWIDE GENERAL STORE",
      title: "Phone accessories, smartwatches, power banks, home items & more.",
      body: `Clear prices in Naira (₦)${paymentLine}`,
      primary: { label: "Shop All Products", href: "/shop" },
      secondary: { label: "Track My Order", href: "/track" },
    },
    {
      id: "deals",
      eyebrow: "DEALS & MARKDOWNS",
      title: "Save on verified Naira deals",
      body: "Shop current markdowns with clear old price crossed out and fast delivery.",
      primary: { label: "Shop Deals", href: "/offers" },
    },
    {
      id: "new",
      eyebrow: "JUST IN IBADAN",
      title: "Explore new arrivals",
      body: "Chargers, earphones, smartwatches, gadgets, fashion & everyday home essentials.",
      primary: { label: "See What’s New", href: "/new-arrivals" },
    },
  ];

  return (
    <section className="app-home-hero section-wrap" aria-labelledby="home-hero-title">
      <HeroCarousel slides={slides} headingId="home-hero-title-mobile" />
      <div className="retail-hero-bento">
        <div className="retail-hero-main">
          <div className="retail-hero-copy">
            <span className="retail-badge-pill">
              <Sparkles size={13} aria-hidden="true" /> NEXTVO IBADAN &amp; NATIONWIDE GENERAL STORE
            </span>
            <h1 id="home-hero-title">Phone accessories, smartwatches, power banks, home items &amp; more.</h1>
            <p>
              Clear prices in Naira (₦)
              {settings.podEnabled
                ? ", your choice of Pay Now or Pay on Delivery."
                : ", with secure Paystack checkout."}
            </p>
            <div className="home-hero-actions">
              <Link className="button button-dark retail-cta-primary shop-now-cta" href="/shop">
                Shop All Products <ArrowRight size={16} />
              </Link>
              <Link className="button button-outline retail-cta-secondary" href="/track">
                Track My Order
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
          <Link href="/offers" className="retail-side-promo retail-side-promo-deals promo-reveal">
            <div>
              <span className="retail-promo-kicker">
                <Flame size={13} aria-hidden="true" /> DEALS &amp; MARKDOWNS
              </span>
              <h2>Save on verified Naira deals</h2>
              <p>Shop current markdowns with clear old price crossed out and fast delivery.</p>
            </div>
            <span className="retail-promo-cta">
              Shop Deals <ArrowRight size={15} />
            </span>
          </Link>

          <Link href="/new-arrivals" className="retail-side-promo retail-side-promo-new promo-reveal">
            <div>
              <span className="retail-promo-kicker">
                <Sparkles size={13} aria-hidden="true" /> JUST IN IBADAN
              </span>
              <h2>Explore new arrivals</h2>
              <p>Chargers, earphones, smartwatches, gadgets, fashion &amp; everyday home essentials.</p>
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
            <QrCode size={20} />
          </span>
          <div>
            <strong>{settings.podEnabled ? "Pay Now or Pay on Delivery" : "Pay Now"}</strong>
            <span>
              {settings.podEnabled
                ? settings.podCoverage === "nationwide"
                  ? "Nationwide POD with Paystack QR"
                  : "Ibadan / Oyo POD with Paystack QR"
                : "Secure Paystack checkout"}
            </span>
          </div>
        </div>
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <Truck size={20} />
          </span>
          <div>
            <strong>Delivery</strong>
            <span className="retail-trust-notes">
              {settings.ibadanSameDayNote} {settings.outsideIbadanDeliveryNote}
            </span>
          </div>
        </div>
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <ShieldCheck size={20} />
          </span>
          <div>
            <strong>Paystack Protected</strong>
            <span>Safe &amp; private checkout</span>
          </div>
        </div>
        <div className="retail-trust-item">
          <span className="retail-trust-icon">
            <RotateCcw size={20} />
          </span>
          <div>
            <strong>
              {settings.returnWindowDaysMin}–{settings.returnWindowDaysMax} Days Easy Return
            </strong>
            <span>Faulty item? Message us on WhatsApp</span>
          </div>
        </div>
      </div>

      <div className="home-spotlight-panel">
        <div className="home-spotlight-heading">
          <div>
            <span className="eyebrow">{products.length ? spotlightLabel : "FEATURED SHOWCASE"}</span>
            <h2>{products.length ? "Popular picks right now" : "Featured store picks"}</h2>
          </div>
          <div className="spotlight-heading-actions">
            {products.length > 0 && (
              <span className="spotlight-live-indicator">
                <i /> Ready for dispatch
              </span>
            )}
            <Link href="/shop" className="text-link">
              View all products <ArrowRight size={15} />
            </Link>
          </div>
        </div>
        {products.length ? (
          <ProductGrid products={products.slice(0, 8)} className="spotlight-rail" floatProducts />
        ) : resolvedSpotlightState === "unavailable" ? (
          <CatalogErrorState />
        ) : (
          <CatalogEmptyState state={resolvedSpotlightState} compact />
        )}
      </div>
    </section>
  );
}

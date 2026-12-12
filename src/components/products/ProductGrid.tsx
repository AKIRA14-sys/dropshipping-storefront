import type { Product } from "@/types/product";
import { ProductCard } from "@/components/products/ProductCard";

export function ProductGrid({
  products,
  className = "",
  showPurchaseAction = true,
  floatProducts = false,
}: {
  products: Product[];
  className?: string;
  showPurchaseAction?: boolean;
  /**
   * Stage 1 motion: marks this rail as a floating featured-product surface
   * (hero spotlight, featured picks, new arrivals). The grid also opts itself
   * into MotionRuntime's off-screen pause gate. Ordinary catalogue grids keep
   * the default `false` so catalogue cards stay clean and lightweight.
   */
  floatProducts?: boolean;
}) {
  return (
    <div
      className={`product-grid ${className}${floatProducts ? " float-products" : ""}`.trim()}
      data-float-section={floatProducts ? "" : undefined}
    >
      {products.map((product) => (
        <ProductCard key={product.id} product={product} showPurchaseAction={showPurchaseAction} />
      ))}
    </div>
  );
}

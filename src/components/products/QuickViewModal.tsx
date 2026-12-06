"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Eye, ImageOff, Minus, Plus, X } from "lucide-react";
import { VariantSelector } from "@/components/products/VariantSelector";
import { buildOptionGroups, evaluateSelection, variantPrice } from "@/lib/variant-selection";
import type { Product, ProductVariant } from "@/types/product";
import type { VariantOptions } from "@/lib/variant-selection";
import { productCompareAtPrice, productDisplayPrice, productHasStock } from "@/lib/catalog-helpers";
import { formatPrice } from "@/lib/utils";
import { AddToCartButton } from "@/components/products/AddToCartButton";
import { ProductCardImage } from "@/components/products/ProductCardImage";

export function QuickViewButton({ product }: { product: Product }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [options, setOptions] = useState<VariantOptions>({});
  const [simpleVariant, setSimpleVariant] = useState("");
  const [quantity, setQuantity] = useState(1);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const gallery = useMemo(() => {
    if (product.images.length > 0) {
      return product.images.map((img) => ({
        src: img.image_url,
        alt: img.alt_text || product.name,
      }));
    }
    if (product.image_url) {
      return [{ src: product.image_url, alt: product.name }];
    }
    return [];
  }, [product]);

  const groups = useMemo(() => buildOptionGroups(product), [product]);
  const usesCombinations = groups.length > 0;
  const selection = useMemo(() => evaluateSelection(product, options), [product, options]);
  const [invalidKeys, setInvalidKeys] = useState<string[]>([]);
  const [blockedMessage, setBlockedMessage] = useState("");

  const selectedVariant: ProductVariant | null = usesCombinations
    ? selection.variant
    : product.variants.length
      ? (product.variants.find((variant) => variant.id === simpleVariant) ?? null)
      : null;

  function validateChoice(): boolean {
    if (usesCombinations) {
      const result = evaluateSelection(product, options);
      if (!result.canAdd) {
        setInvalidKeys(
          result.missing.length
            ? groups.filter((group) => !options[group.key]?.trim()).map((group) => group.key)
            : [],
        );
        setBlockedMessage(result.message);
        return false;
      }
    } else if (product.variants.length && !selectedVariant) {
      setBlockedMessage("Choose an option to continue.");
      return false;
    }
    setInvalidKeys([]);
    setBlockedMessage("");
    return true;
  }

  const displayPrice = variantPrice(selectedVariant, product) || productDisplayPrice(product);
  const comparePrice = selectedVariant ? null : productCompareAtPrice(product);
  const onSale = comparePrice !== null && comparePrice > displayPrice;
  const available = productHasStock(product);
  const stock = usesCombinations
    ? (selection.variant?.stock_quantity ?? null)
    : (selectedVariant?.stock_quantity ?? (product.variants.length ? null : product.stock_quantity));
  const maxQty = stock === null ? 1 : Math.min(20, Math.max(1, stock));
  const currentImage = gallery[activeImageIndex] ?? gallery[0] ?? null;

  return (
    <>
      <button
        type="button"
        className="quick-view-trigger"
        aria-label={`Quick view ${product.name}`}
        title="Quick view"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <Eye size={16} strokeWidth={2} />
      </button>

      {mounted &&
        open &&
        createPortal(
          <div
            className="quick-view-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`Quick view: ${product.name}`}
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(false);
            }}
          >
            <div className="quick-view-modal">
              <button
                type="button"
                className="quick-view-close"
                aria-label="Close quick view"
                onClick={() => setOpen(false)}
              >
                <X size={19} />
              </button>

              <div className="quick-view-media">
                <div className="quick-view-main-image">
                  {currentImage ? (
                    <ProductCardImage
                      src={currentImage.src}
                      alt={currentImage.alt}
                      sizes="(max-width: 760px) 90vw, 420px"
                      className="product-image"
                    />
                  ) : (
                    <div className="product-image-placeholder">
                      <ImageOff size={32} aria-hidden="true" />
                      <span>No image</span>
                    </div>
                  )}
                </div>
                {gallery.length > 1 && (
                  <div className="quick-view-thumbs">
                    {gallery.slice(0, 5).map((img, index) => (
                      <button
                        key={`${img.src}-${index}`}
                        type="button"
                        className={`quick-view-thumb ${index === activeImageIndex ? "is-active" : ""}`}
                        aria-label={`Preview photo ${index + 1}`}
                        onClick={() => setActiveImageIndex(index)}
                      >
                        <ProductCardImage
                          src={img.src}
                          alt={img.alt}
                          sizes="64px"
                          className="product-image"
                        />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="quick-view-info">
                <span className="eyebrow">
                  {product.category_name}
                  {product.subcategory_name ? ` · ${product.subcategory_name}` : ""}
                </span>
                {product.brand && <p className="quick-view-brand">{product.brand}</p>}
                <h2 className="quick-view-title">{product.name}</h2>

                <div className="quick-view-price-row">
                  <strong>{formatPrice(displayPrice, product.currency_code)}</strong>
                  {onSale && comparePrice !== null && (
                    <del>{formatPrice(comparePrice, product.currency_code)}</del>
                  )}
                  <span className={`quick-view-stock ${available ? "in-stock" : "out-stock"}`}>
                    {!available
                      ? "Out of stock"
                      : stock !== null && stock <= 5
                        ? `Only ${stock} left`
                        : "In stock"}
                  </span>
                </div>

                {product.description && (
                  <p className="quick-view-desc">
                    {product.description.length > 180
                      ? `${product.description.slice(0, 180).trimEnd()}…`
                      : product.description}
                  </p>
                )}

                {product.variants.length > 0 && (
                  <div className="quick-view-variants">
                    <VariantSelector
                      product={product}
                      options={options}
                      onChange={(next) => {
                        setOptions(next);
                        setBlockedMessage("");
                        setInvalidKeys((current) => current.filter((key) => !next[key]?.trim()));
                      }}
                      invalidKeys={invalidKeys}
                      simpleVariantId={simpleVariant}
                      onSimpleVariantChange={setSimpleVariant}
                      compact
                    />
                    {blockedMessage && (
                      <p className="variant-blocked" role="alert">
                        {blockedMessage}
                      </p>
                    )}
                  </div>
                )}

                {(product.variants.length === 0 || selectedVariant !== null) && available && (
                  <div className="quick-view-qty">
                    <span>Qty</span>
                    <div className="mini-cart-stepper">
                      <button
                        type="button"
                        aria-label="Decrease quantity"
                        disabled={quantity <= 1}
                        onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      >
                        <Minus size={13} />
                      </button>
                      <span>{quantity}</span>
                      <button
                        type="button"
                        aria-label="Increase quantity"
                        disabled={quantity >= maxQty}
                        onClick={() => setQuantity((q) => Math.min(maxQty, q + 1))}
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                )}

                <div className="quick-view-actions">
                  <AddToCartButton
                    product={product}
                    selectedVariant={selectedVariant}
                    quantity={quantity}
                    actionLabel={
                      product.variants.length && !selectedVariant ? "Choose an option above" : "Add to bag"
                    }
                    beforeAdd={validateChoice}
                    onAdded={() => setOpen(false)}
                  />
                  <Link
                    href={`/products/${product.slug}`}
                    className="button button-outline"
                    onClick={() => setOpen(false)}
                  >
                    Full Product Details <ArrowUpRight size={15} />
                  </Link>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

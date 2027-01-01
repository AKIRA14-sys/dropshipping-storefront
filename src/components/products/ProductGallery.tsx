"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from "react";
import { ChevronLeft, ChevronRight, ImageOff, Maximize2, Play, X } from "lucide-react";
import { productVideoMime } from "@/lib/product-video";
import { isOptimizableImageSrc } from "@/lib/utils";
import {
  matchColourImage,
  VARIANT_COLOUR_CHANGE_EVENT,
  type VariantColourChangeDetail,
} from "@/lib/variant-image";
import type { Product } from "@/types/product";

export function ProductGallery({ product }: { product: Product }) {
  const images = useMemo(() => {
    const galleryFallbackUrl =
      product.image_url && product.image_url !== product.card_image_url ? product.image_url : null;
    return product.images.length
      ? product.images
      : galleryFallbackUrl
        ? [{ id: product.id, image_url: galleryFallbackUrl, alt_text: product.name, sort_order: 0 }]
        : [];
  }, [product]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [leaving, setLeaving] = useState<{ image: (typeof images)[number]; key: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const zoomButtonRef = useRef<HTMLButtonElement>(null);
  const previouslyOpen = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const transitionKey = useRef(0);
  const leavingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const image = images[Math.min(activeIndex, Math.max(images.length - 1, 0))];
  const imageCount = images.length;
  // One optional demonstration video joins the gallery as an extra slot. It is only
  // offered for an approved, host-checked, supported file, and is never autoplayed.
  const [videoOpen, setVideoOpen] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const videoSrc = product.product_video_url ?? null;
  const videoMime = videoSrc ? productVideoMime(videoSrc) : null;
  const video = videoSrc && videoMime && !videoFailed ? { src: videoSrc, mime: videoMime } : null;
  const videoPoster = product.product_video_poster_url ?? null;
  const videoTitle = product.product_video_title || `${product.name} demonstration`;

  /**
   * Crossfade navigation: the outgoing frame fades/scales away over the
   * incoming one (styles in src/styles/motion.css §6). Under reduced motion
   * the layers simply swap.
   */
  const showImage = useCallback(
    (index: number) => {
      setVideoOpen(false);
      if (imageCount === 0) return;
      const next = ((index % imageCount) + imageCount) % imageCount;
      if (next === activeIndex) return;
      const outgoing = images[Math.min(activeIndex, Math.max(images.length - 1, 0))];
      if (outgoing) {
        transitionKey.current += 1;
        setLeaving({ image: outgoing, key: transitionKey.current });
        if (leavingTimer.current) clearTimeout(leavingTimer.current);
        leavingTimer.current = setTimeout(() => setLeaving(null), 500);
      }
      setActiveIndex(next);
    },
    [imageCount, images, activeIndex],
  );

  useEffect(() => {
    return () => {
      if (leavingTimer.current) clearTimeout(leavingTimer.current);
    };
  }, []);

  /**
   * Automatic colour-variant image switching (Stage 1 Part 4D): when the
   * purchase panel reports a colour choice and one of this product's genuine
   * images depicts that colour (matched through alt text — see
   * lib/variant-image.ts), glide to it. When the data has no such image the
   * gallery keeps its current photo: never fabricated, never CSS-filtered.
   */
  useEffect(() => {
    function onColourChange(event: Event) {
      const detail = (event as CustomEvent<VariantColourChangeDetail>).detail;
      const match = matchColourImage(images, detail?.colourValue ?? null, product.name);
      if (match !== null) showImage(match);
    }
    window.addEventListener(VARIANT_COLOUR_CHANGE_EVENT, onColourChange);
    return () => window.removeEventListener(VARIANT_COLOUR_CHANGE_EVENT, onColourChange);
  }, [images, product.name, showImage]);

  function onTouchStart(event: TouchEvent<HTMLDivElement>) {
    const touch = event.changedTouches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
  }
  function onTouchEnd(event: TouchEvent<HTMLDivElement>) {
    if (!touchStart.current || imageCount < 2) return;
    const start = touchStart.current;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    touchStart.current = null;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) showImage(activeIndex + (dx < 0 ? 1 : -1));
  }

  useEffect(() => {
    if (!zoomOpen) {
      if (previouslyOpen.current) zoomButtonRef.current?.focus();
      previouslyOpen.current = false;
      return;
    }
    previouslyOpen.current = true;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setZoomOpen(false);
      }
      if (event.key === "ArrowRight" && imageCount > 1) showImage(activeIndex + 1);
      if (event.key === "ArrowLeft" && imageCount > 1) showImage(activeIndex - 1);
      if (event.key === "Tab" && dialogRef.current) {
        const buttons = [...dialogRef.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        if (!buttons.length) return;
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === dialogRef.current) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === dialogRef.current) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    dialogRef.current?.focus();
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomOpen, imageCount, activeIndex, showImage]);

  const thumbnailCount = imageCount + (video ? 1 : 0);
  const thumbnails = (
    <div className="gallery-thumbnails" aria-label="Product images and video">
      {images.map((item, index) => (
        <button
          key={item.id}
          type="button"
          className={!videoOpen && index === activeIndex ? "active" : ""}
          aria-label={`Show image ${index + 1}: ${item.alt_text}`}
          aria-pressed={!videoOpen && index === activeIndex}
          onClick={() => showImage(index)}
        >
          <Image
            src={item.image_url}
            alt=""
            fill
            sizes="80px"
            unoptimized={!isOptimizableImageSrc(item.image_url)}
          />
        </button>
      ))}
      {video && (
        <button
          type="button"
          className={`gallery-video-thumb${videoOpen ? " active" : ""}`}
          aria-label="Play product demonstration video"
          aria-pressed={videoOpen}
          onClick={() => setVideoOpen(true)}
        >
          {videoPoster ? (
            <Image
              src={videoPoster}
              alt=""
              fill
              sizes="80px"
              unoptimized={!isOptimizableImageSrc(videoPoster)}
            />
          ) : null}
          <Play size={18} aria-hidden="true" />
          <span className="sr-only">Video</span>
        </button>
      )}
    </div>
  );

  // With no photos, the video is the gallery's only slot, so it shows by default.
  if (video && (videoOpen || !image)) {
    return (
      <div className="product-gallery">
        <div className="detail-image detail-video-frame">
          <video
            key={video.src}
            className="detail-product-video"
            controls
            playsInline
            preload="none"
            poster={videoPoster ?? undefined}
            aria-label={videoTitle}
            onError={() => setVideoFailed(true)}
          >
            <source src={video.src} type={video.mime} />
            Your browser does not support this video.
          </video>
        </div>
        {thumbnailCount > 1 && thumbnails}
        {image && (
          <button type="button" className="gallery-back-to-photos" onClick={() => setVideoOpen(false)}>
            Back to photos
          </button>
        )}
      </div>
    );
  }

  if (!image) {
    return (
      <div
        className="detail-gallery-empty"
        role="img"
        aria-label={`No product image available for ${product.name}`}
      >
        <ImageOff size={34} aria-hidden="true" />
        <span>Product image coming soon</span>
      </div>
    );
  }

  const optimizable = isOptimizableImageSrc(image.image_url);
  return (
    <div className="product-gallery">
      <div className="detail-image" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <Image
          src={image.image_url}
          alt={image.alt_text || product.name}
          fill
          priority
          sizes="(max-width: 760px) 100vw, 55vw"
          className="detail-product-img"
          unoptimized={!optimizable}
        />
        {leaving && (
          <Image
            key={leaving.key}
            src={leaving.image.image_url}
            alt=""
            fill
            sizes="(max-width: 760px) 100vw, 55vw"
            className="detail-product-img is-leaving"
            unoptimized={!isOptimizableImageSrc(leaving.image.image_url)}
          />
        )}
        <button
          ref={zoomButtonRef}
          className="gallery-zoom"
          type="button"
          onClick={() => setZoomOpen(true)}
          aria-label="Zoom product image"
        >
          <Maximize2 size={17} />
        </button>
        {imageCount > 1 && (
          <div className="gallery-arrows">
            <button type="button" aria-label="Previous image" onClick={() => showImage(activeIndex - 1)}>
              <ChevronLeft size={19} />
            </button>
            <span>
              {activeIndex + 1} / {imageCount}
            </span>
            <button type="button" aria-label="Next image" onClick={() => showImage(activeIndex + 1)}>
              <ChevronRight size={19} />
            </button>
          </div>
        )}
      </div>
      {thumbnailCount > 1 && thumbnails}
      {zoomOpen && (
        <div
          className="gallery-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Zoomed image of ${product.name}`}
          tabIndex={-1}
          ref={dialogRef}
        >
          <button
            className="lightbox-close"
            type="button"
            onClick={() => setZoomOpen(false)}
            aria-label="Close image zoom"
          >
            <X size={22} />
          </button>
          {imageCount > 1 && (
            <button
              className="lightbox-prev"
              type="button"
              onClick={() => showImage(activeIndex - 1)}
              aria-label="Previous image"
            >
              <ChevronLeft size={24} />
            </button>
          )}
          <Image
            src={image.image_url}
            alt={image.alt_text || product.name}
            fill
            sizes="100vw"
            className="lightbox-image"
            unoptimized={!optimizable}
          />
          {imageCount > 1 && (
            <button
              className="lightbox-next"
              type="button"
              onClick={() => showImage(activeIndex + 1)}
              aria-label="Next image"
            >
              <ChevronRight size={24} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

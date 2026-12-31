"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, ImageOff, Loader2, QrCode, X } from "lucide-react";
import { productPathFromQrPayload } from "@/lib/qr-payload";
import { formatPrice } from "@/lib/utils";
import { dHash, greyGridFromRgba, rankVisualMatches, type HashedProduct } from "@/lib/visual-search";
import type { Product } from "@/types/product";

/**
 * Header camera menu: scan a product QR code, or search the catalogue with a photo.
 * Camera access is requested only after the shopper taps an option. Nothing is sent to
 * a server: QR decoding and photo matching run on the device, against this store's own
 * catalogue.
 */

type Mode = "menu" | "qr" | "photo";

export function CameraSearchButton() {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("menu");
  const [notice, setNotice] = useState("");
  const router = useRouter();

  function close() {
    setOpen(false);
    setMode("menu");
    setNotice("");
  }

  function goToProduct(path: string) {
    close();
    router.push(path);
  }

  return (
    <>
      <button
        type="button"
        className="header-action-link camera-search-trigger"
        aria-label="Search with camera"
        onClick={() => setOpen(true)}
      >
        <Camera size={19} strokeWidth={1.9} aria-hidden="true" />
      </button>
      {open && (
        <div className="camera-sheet-backdrop" onClick={close}>
          <div
            className="camera-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Camera search"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="camera-sheet-head">
              <strong>
                {mode === "menu" ? "Camera search" : mode === "qr" ? "Scan product QR" : "Search with photo"}
              </strong>
              <button type="button" className="camera-sheet-close" aria-label="Close" onClick={close}>
                <X size={18} />
              </button>
            </div>
            {notice && (
              <p className="camera-notice" role="status">
                {notice}
              </p>
            )}
            {mode === "menu" && (
              <div className="camera-menu">
                <button type="button" className="camera-menu-item" onClick={() => setMode("qr")}>
                  <QrCode size={18} aria-hidden="true" /> Scan product QR
                </button>
                <button type="button" className="camera-menu-item" onClick={() => setMode("photo")}>
                  <Camera size={18} aria-hidden="true" /> Search with photo
                </button>
              </div>
            )}
            {mode === "qr" && (
              <QrScanner
                onFound={goToProduct}
                onRefused={() => setNotice("QR not recognized for this store.")}
                onBack={() => setMode("menu")}
              />
            )}
            {mode === "photo" && <PhotoSearch onOpen={goToProduct} onBack={() => setMode("menu")} />}
          </div>
        </div>
      )}
    </>
  );
}

type BarcodeDetectorLike = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };

function QrScanner({
  onFound,
  onRefused,
  onBack,
}: {
  onFound: (path: string) => void;
  onRefused: () => void;
  onBack: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<"idle" | "starting" | "scanning" | "unavailable">("idle");
  const [error, setError] = useState("");
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const storeOrigin = typeof window === "undefined" ? "" : window.location.origin;

  useEffect(() => stopCamera, []);

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  async function startCamera() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("unavailable");
      setError("This browser cannot open the camera here. Choose a QR photo instead.");
      return;
    }
    setStatus("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      if (!videoRef.current) return;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      setStatus("scanning");
      void scanLoop();
    } catch {
      setStatus("unavailable");
      setError("Camera permission was not granted. You can still choose a QR photo.");
    }
  }

  async function scanLoop() {
    const video = videoRef.current;
    if (!video) return;
    const detectorCtor = (window as unknown as { BarcodeDetector?: new (o: object) => BarcodeDetectorLike })
      .BarcodeDetector;
    const detector = detectorCtor ? new detectorCtor({ formats: ["qr_code"] }) : null;
    const jsQR = detector ? null : (await import("jsqr")).default;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    let finished = false;

    const tick = async () => {
      if (finished || !streamRef.current) return;
      if (video.readyState >= 2) {
        try {
          let payload: string | null = null;
          if (detector) {
            const hits = await detector.detect(video);
            payload = hits[0]?.rawValue ?? null;
          } else if (context && jsQR) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            context.drawImage(video, 0, 0);
            const frame = context.getImageData(0, 0, canvas.width, canvas.height);
            payload = jsQR(frame.data, frame.width, frame.height)?.data ?? null;
          }
          if (payload) {
            finished = true;
            const path = productPathFromQrPayload(payload, storeOrigin);
            stopCamera();
            if (path) onFound(path);
            else {
              onRefused();
              setStatus("idle");
            }
            return;
          }
        } catch {
          // A single unreadable frame is not an error; keep scanning.
        }
      }
      window.setTimeout(tick, 250);
    };
    void tick();
  }

  async function decodeFile(file: File) {
    setError("");
    const { default: jsQR } = await import("jsqr");
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) return setError("Could not read that image.");
    context.drawImage(bitmap, 0, 0);
    const frame = context.getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(frame.data, frame.width, frame.height)?.data ?? null;
    const path = decoded ? productPathFromQrPayload(decoded, storeOrigin) : null;
    if (path) onFound(path);
    else onRefused();
  }

  return (
    <div className="camera-body">
      {status !== "unavailable" && (
        <video ref={videoRef} className="camera-video" playsInline muted aria-label="Camera preview" />
      )}
      {status === "idle" && (
        <button type="button" className="camera-secondary" onClick={() => void startCamera()}>
          Open camera instead
        </button>
      )}
      {status === "starting" && (
        <p className="camera-hint">
          <Loader2 size={14} className="camera-spin" aria-hidden="true" /> Starting camera…
        </p>
      )}
      {status === "scanning" && <p className="camera-hint">Point the camera at the product QR code.</p>}
      <button type="button" className="camera-primary" onClick={() => fileRef.current?.click()}>
        Choose a QR photo
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void decodeFile(file);
          event.target.value = "";
        }}
      />
      {error && (
        <p className="camera-hint" role="status">
          {error}
        </p>
      )}
      <button
        type="button"
        className="camera-back"
        onClick={() => {
          stopCamera();
          onBack();
        }}
      >
        Back
      </button>
    </div>
  );
}

const SCAN_SIZE = { width: 9, height: 8 };
const MAX_COMPARE = 300;
const CONCURRENCY = 6;
const hashCache = new Map<string, Promise<string | null>>();

/** dHash of an image URL, or null when the image cannot be read (e.g. no CORS header). */
function hashImageUrl(url: string): Promise<string | null> {
  const cached = hashCache.get(url);
  if (cached) return cached;
  const pending = new Promise<string | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = SCAN_SIZE.width;
        canvas.height = SCAN_SIZE.height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return resolve(null);
        context.drawImage(image, 0, 0, SCAN_SIZE.width, SCAN_SIZE.height);
        const data = context.getImageData(0, 0, SCAN_SIZE.width, SCAN_SIZE.height).data;
        resolve(dHash(greyGridFromRgba(data)));
      } catch {
        resolve(null); // canvas is tainted: the image is not readable cross-origin
      }
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
  hashCache.set(url, pending);
  return pending;
}

async function hashImageFile(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = SCAN_SIZE.width;
  canvas.height = SCAN_SIZE.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(bitmap, 0, 0, SCAN_SIZE.width, SCAN_SIZE.height);
  return dHash(greyGridFromRgba(context.getImageData(0, 0, SCAN_SIZE.width, SCAN_SIZE.height).data));
}

type PhotoResult = { product: Product; distance: number };

type SmartState = { kind: "matched"; matches: SmartMatch[] } | { kind: "no-match" };

interface SmartMatch {
  id: string;
  slug: string;
  name: string;
  priceNgn: number;
  imageUrl: string | null;
  purchasable: boolean;
}

interface SmartResponse {
  status: "matched" | "no-match" | "invalid" | "unavailable" | "rate-limited";
  matches?: SmartMatch[];
  error?: string;
}

function PhotoSearch({ onOpen, onBack }: { onOpen: (path: string) => void; onBack: () => void }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState<PhotoResult[] | null>(null);
  const [smart, setSmart] = useState<SmartState | null>(null);
  const [error, setError] = useState("");

  async function searchOnDevice(file: File) {
    const queryHash = await hashImageFile(file);
    setProgress("Finding similar products in our store…");
    const response = await fetch("/api/search", { cache: "no-store" });
    if (!response.ok) throw new Error("catalogue");
    const body = (await response.json()) as { products?: Product[] };
    const products = (body.products ?? [])
      .filter((product) => (product.card_image_url || product.image_url) && !product.variantsUnverified)
      .slice(0, MAX_COMPARE);

    const hashed: (HashedProduct & { product: Product })[] = [];
    let unreadable = 0;
    for (let i = 0; i < products.length; i += CONCURRENCY) {
      const batch = products.slice(i, i + CONCURRENCY);
      const hashes = await Promise.all(
        batch.map((product) => hashImageUrl(product.card_image_url || product.image_url || "")),
      );
      batch.forEach((product, index) => {
        const hash = hashes[index];
        if (hash) hashed.push({ id: product.id, hash, product });
        else unreadable += 1;
      });
      setProgress(`Compared ${Math.min(i + CONCURRENCY, products.length)} of ${products.length} products…`);
    }

    const ranked = rankVisualMatches(queryHash, hashed);
    const byId = new Map(hashed.map((entry) => [entry.id, entry.product]));
    setResults(ranked.map((match) => ({ product: byId.get(match.id)!, distance: match.distance })));
    setProgress(unreadable ? `${unreadable} product photos could not be compared on this device.` : "");
  }

  async function search(file: File) {
    setBusy(true);
    setError("");
    setResults(null);
    setSmart(null);
    setPreview(URL.createObjectURL(file));
    setProgress("Analysing your photo…");
    try {
      const form = new FormData();
      form.append("photo", file);
      const response = await fetch("/api/search/visual", { method: "POST", body: form, cache: "no-store" });
      const body = (await response.json().catch(() => null)) as SmartResponse | null;
      if (body?.status === "matched") {
        setSmart({ kind: "matched", matches: body.matches ?? [] });
        setProgress("");
      } else if (body?.status === "no-match") {
        setSmart({ kind: "no-match" });
        setProgress("");
      } else if (response.status === 413 || response.status === 400) {
        setError(body?.error ?? "Please upload a JPEG, PNG or WebP photo under 5 MB.");
      } else if (response.status === 429) {
        setError("Too many photo searches. Please wait a minute and try again.");
      } else {
        // Smart search unavailable: fall back to the on-device visual match.
        setProgress("Smart matching is unavailable, so we are comparing photos on this device…");
        await searchOnDevice(file);
      }
    } catch {
      try {
        setProgress("Comparing photos on this device…");
        await searchOnDevice(file);
      } catch {
        setError("Photo search is unavailable right now. Please try again or browse the shop.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="camera-body">
      <p className="camera-hint">
        Choose a photo of the item. We match it only against products in this store. Your photo is used for
        this search and is not kept.
      </p>
      {preview && <img className="camera-preview" src={preview} alt="Your photo" />}
      <button
        type="button"
        className="camera-primary"
        disabled={busy}
        onClick={() => fileRef.current?.click()}
      >
        {busy ? "Searching…" : preview ? "Choose another photo" : "Choose from gallery"}
      </button>
      <button
        type="button"
        className="camera-secondary"
        disabled={busy}
        onClick={() => cameraRef.current?.click()}
      >
        Use camera instead
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void search(file);
          event.target.value = "";
        }}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void search(file);
          event.target.value = "";
        }}
      />
      {busy && progress && <p className="camera-hint">{progress}</p>}
      {error && (
        <p className="camera-error" role="alert">
          {error}
        </p>
      )}
      {smart?.kind === "no-match" && !busy && (
        <p className="camera-hint" role="status">
          <ImageOff size={14} aria-hidden="true" /> No close product match found. Try another picture or
          browse the store.
        </p>
      )}
      {smart?.kind === "matched" && !busy && (
        <ul className="camera-results">
          {smart.matches.map((match) => (
            <li key={match.id}>
              <button type="button" onClick={() => onOpen(`/products/${match.slug}`)}>
                {match.imageUrl && <img src={match.imageUrl} alt="" width={48} height={48} loading="lazy" />}
                <span>{match.name}</span>
                <span>{formatPrice(match.priceNgn)}</span>
                {!match.purchasable && <span>View only for now</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {results && !busy && !smart && (
        <>
          {progress && <p className="camera-hint">{progress}</p>}
          {results.length === 0 ? (
            <p className="camera-hint">
              <ImageOff size={14} aria-hidden="true" /> No close matches. Try a clearer photo or browse the
              shop.
            </p>
          ) : (
            <ul className="camera-results">
              {results.map(({ product }) => (
                <li key={product.id}>
                  <button type="button" onClick={() => onOpen(`/products/${product.slug}`)}>
                    {product.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <button type="button" className="camera-back" onClick={onBack}>
        Back
      </button>
    </div>
  );
}

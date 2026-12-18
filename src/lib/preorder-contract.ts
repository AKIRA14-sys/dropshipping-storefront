/**
 * NEXTVO Pre-Order integration adapter — the ONLY module that knows pre-order
 * field names and vocabulary. Isomorphic (safe in client components). When the
 * Admin session lands its real schema, reconcile names HERE and in migration
 * 014 only (docs/preorder-admin-integration.md §3).
 */

export type FulfilmentType = "IN_STOCK" | "PRE_ORDER";

export interface PreOrderInfo {
  /** Per-product Admin switch. */
  enabled: boolean;
  /** Configured calendar-day estimates — never hardcoded in UI. */
  estimateMinDays: number | null;
  estimateMaxDays: number | null;
  /** Public message configured by Admin (never supplier/internal notes). */
  message: string;
}

export interface ProductFulfilment {
  type: FulfilmentType;
  preOrder: PreOrderInfo | null;
}

/**
 * Columns the storefront may read from products. Anything else (supplier
 * costs, source_data, internal notes) must NEVER be selected.
 */
export const PRE_ORDER_PRODUCT_COLUMNS =
  "fulfilment_type, pre_order_enabled, pre_order_estimate_min_days, pre_order_estimate_max_days, pre_order_message";

/** Probe column used by detectPreOrderSupport() to activate the contract. */
export const PRE_ORDER_PROBE_COLUMN = "fulfilment_type";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Delivery window = purchase date + calendar days (Part 2.2). Dynamic — the
 * caller never supplies literal dates.
 */
export function estimateDeliveryRange(
  purchaseDate: Date,
  minDays: number,
  maxDays: number,
): { start: Date; end: Date } {
  const base = new Date(purchaseDate.getTime());
  base.setHours(12, 0, 0, 0);
  return {
    start: new Date(base.getTime() + minDays * DAY_MS),
    end: new Date(base.getTime() + maxDays * DAY_MS),
  };
}

/** Human label that always marks the range as an estimate, never a promise. */
export function formatDeliveryRange(range: { start: Date; end: Date }): string {
  const fmt = (date: Date) =>
    date.toLocaleDateString("en-GB", { month: "short", day: "numeric", timeZone: "UTC" });
  return `Estimated delivery: ${fmt(range.start)} – ${fmt(range.end)} (estimate, not a guaranteed date)`;
}

/**
 * Canonical customer acknowledgement. The duration comes from the product's
 * actual configuration (Part 2.4) — identical text is generated server-side by
 * migration 014's create_checkout_order.
 */
export function buildPreOrderAckText(minDays: number, maxDays: number): string {
  return (
    `I understand this is a Pre-Order product. It ships from overseas and estimated delivery ` +
    `takes ${minDays}–${maxDays} days. Tracking information will be provided when available ` +
    `after supplier dispatch.`
  );
}

/* ─────────────────────────────────────────────────────────────────────────
 * Fulfilment status vocabulary (Part 3.1). Display labels describe verified
 * states only — the storefront never fabricates transitions or locations.
 * ───────────────────────────────────────────────────────────────────── */

export type PreOrderStatusKey =
  | "pre_order_confirmed"
  | "waiting_for_supplier"
  | "ordered_from_supplier"
  | "awaiting_supplier_dispatch"
  | "in_transit"
  | "arrived_nigeria"
  | "with_speedaf"
  | "out_for_delivery"
  | "delivered"
  | "delayed"
  | "cancelled_refunded";

export const PRE_ORDER_STATUS_ORDER: readonly PreOrderStatusKey[] = [
  "pre_order_confirmed",
  "waiting_for_supplier",
  "ordered_from_supplier",
  "awaiting_supplier_dispatch",
  "in_transit",
  "arrived_nigeria",
  "with_speedaf",
  "out_for_delivery",
  "delivered",
  "delayed",
  "cancelled_refunded",
];

export interface PreOrderStatusMeta {
  key: string;
  label: string;
  /** Where this step happens: overseas supplier chain, Nigeria, completion, or exception. */
  group: "supplier" | "local" | "done" | "exception";
  description: string;
}

const STATUS_META: Record<PreOrderStatusKey, Omit<PreOrderStatusMeta, "key">> = {
  pre_order_confirmed: {
    label: "Pre-Order Confirmed",
    group: "supplier",
    description: "Payment confirmed. Your item is queued for our supplier order process.",
  },
  waiting_for_supplier: {
    label: "Waiting to Order from Supplier",
    group: "supplier",
    description: "We are preparing to place the supplier order for your item.",
  },
  ordered_from_supplier: {
    label: "Ordered from Supplier",
    group: "supplier",
    description: "Your item has been ordered from the overseas supplier.",
  },
  awaiting_supplier_dispatch: {
    label: "Awaiting Supplier Dispatch",
    group: "supplier",
    description: "The supplier is preparing your item for dispatch.",
  },
  in_transit: {
    label: "In Transit from China",
    group: "supplier",
    description: "Your item is travelling from the overseas supplier toward Nigeria.",
  },
  arrived_nigeria: {
    label: "Arrived in Nigeria",
    group: "local",
    description: "Your item has arrived in Nigeria and is being processed for local delivery.",
  },
  with_speedaf: {
    label: "With Speedaf",
    group: "local",
    description: "Your item is with our local delivery partner for last-mile delivery.",
  },
  out_for_delivery: {
    label: "Out for Delivery",
    group: "local",
    description: "Your item is out for delivery to your address.",
  },
  delivered: {
    label: "Delivered",
    group: "done",
    description: "Your item has been delivered.",
  },
  delayed: {
    label: "Delayed",
    group: "exception",
    description: "This order is experiencing a delay. We will update you when we have news.",
  },
  cancelled_refunded: {
    label: "Cancelled or Refunded",
    group: "exception",
    description: "This pre-order was cancelled or refunded.",
  },
};

/** Safe lookup: unknown/future statuses render honestly without crashing. */
export function preOrderStatusMeta(key: string): PreOrderStatusMeta {
  const known = (STATUS_META as Record<string, Omit<PreOrderStatusMeta, "key">>)[key];
  if (known) return { key, ...known };
  return {
    key,
    label: key.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    group: "exception",
    description: "Status recorded by the store team.",
  };
}

export interface FulfilmentHistoryEntry {
  status: string;
  at: string;
  note?: string | null;
}

/** Timeline entries come from Supabase only; sort newest-last, tolerate junk. */
export function readFulfilmentHistory(value: unknown): FulfilmentHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .filter((entry) => typeof entry.status === "string" && typeof entry.at === "string")
    .map((entry) => ({
      status: String(entry.status),
      at: String(entry.at),
      note: typeof entry.note === "string" ? entry.note : null,
    }));
}

/* ─────────────────────────────────────────────────────────────────────────
 * Row readers — fail closed. Absent contract columns mean today's legacy
 * in-stock behaviour; invalid PRE_ORDER configuration makes the product NOT
 * purchasable (never silently sold as in-stock).
 * ───────────────────────────────────────────────────────────────────── */

export function readFulfilmentFromRow(row: Record<string, unknown>): ProductFulfilment {
  const isPreOrder = String(row.fulfilment_type ?? "").toUpperCase() === "PRE_ORDER";
  if (!isPreOrder) return { type: "IN_STOCK", preOrder: null };
  const minRaw = Number(row.pre_order_estimate_min_days);
  const maxRaw = Number(row.pre_order_estimate_max_days);
  return {
    type: "PRE_ORDER",
    preOrder: {
      enabled: row.pre_order_enabled === true,
      estimateMinDays: Number.isInteger(minRaw) && minRaw > 0 ? minRaw : null,
      estimateMaxDays: Number.isInteger(maxRaw) && maxRaw > 0 ? maxRaw : null,
      message: typeof row.pre_order_message === "string" ? row.pre_order_message.trim() : "",
    },
  };
}

/**
 * A PRE_ORDER product is purchasable only with a valid, enabled, globally
 * enabled configuration. IN_STOCK purchasability stays with stock logic.
 */
export function isPreOrderPurchasable(fulfilment: ProductFulfilment, globalPreOrderEnabled = true): boolean {
  if (fulfilment.type !== "PRE_ORDER") return true;
  const info = fulfilment.preOrder;
  if (!info || !info.enabled || !globalPreOrderEnabled) return false;
  return (
    info.estimateMinDays !== null &&
    info.estimateMaxDays !== null &&
    info.estimateMaxDays >= info.estimateMinDays &&
    info.estimateMinDays >= 1 &&
    info.estimateMaxDays <= 180
  );
}

// ---------------------------------------------------------------------------
// Tracking display (Part 3.2). Only real, stored tracking records are ever
// shown; otherwise the verbatim fallback text applies. Tracking numbers and
// links are NEVER generated or guessed by the storefront.
// ---------------------------------------------------------------------------

export const TRACKING_FALLBACK_TEXT =
  "Tracking information is not available yet. We will update your order when your supplier dispatches the product.";

export interface TrackingRecord {
  kind: "supplier" | "speedaf";
  label: string;
  number: string | null;
  /** Shown only when it is a real http(s) URL stored by Admin. */
  url: string | null;
  available: boolean;
}

export interface TrackingDisplay {
  available: boolean;
  /** At most two records, supplier first: overseas leg then Nigerian last-mile. */
  records: TrackingRecord[];
  /** Human label of the latest verified status-history entry. */
  latestStatus: string | null;
  /** Timestamp of the latest verified update (history entry, else stored update time). */
  lastUpdate: string | null;
}

function safeTrackingUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.toString();
  } catch {
    return null;
  }
  return null;
}

function safeTrackingNumber(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function trackingDisplayFor(row: Record<string, unknown>): TrackingDisplay {
  const records: TrackingRecord[] = [];
  const supplierNumber = safeTrackingNumber(row.supplier_tracking_number);
  const supplierUrl = safeTrackingUrl(row.supplier_tracking_url);
  if (supplierNumber !== null || supplierUrl !== null) {
    records.push({
      kind: "supplier",
      label: "Supplier (Overseas)",
      number: supplierNumber,
      url: supplierUrl,
      available: true,
    });
  }
  const localNumber = safeTrackingNumber(row.local_tracking_number);
  const localUrl = safeTrackingUrl(row.local_tracking_url);
  if (localNumber !== null || localUrl !== null) {
    records.push({
      kind: "speedaf",
      label: "Speedaf (Nigeria)",
      number: localNumber,
      url: localUrl,
      available: true,
    });
  }

  const history = readFulfilmentHistory(row.fulfilment_history);
  const latest = history.length ? history[history.length - 1]! : null;
  const latestStatus = latest ? preOrderStatusMeta(latest.status).label : null;
  const lastUpdate =
    latest?.at ??
    (typeof row.tracking_updated_at === "string" && row.tracking_updated_at ? row.tracking_updated_at : null);

  return {
    available: records.length > 0,
    records,
    latestStatus,
    lastUpdate,
  };
}

// ---------------------------------------------------------------------------
// Visual fulfilment timeline (Part 3.1), derived only from real status history.
// ---------------------------------------------------------------------------

export interface FulfilmentTimelineStep {
  key: PreOrderStatusKey;
  label: string;
  group: PreOrderStatusMeta["group"];
  state: "done" | "current" | "upcoming" | "exception";
  at: string | null;
}

export function buildFulfilmentTimeline(
  history: FulfilmentHistoryEntry[],
  currentStatus: string,
): FulfilmentTimelineStep[] {
  const atByStatus = new Map<string, string>();
  for (const entry of history) atByStatus.set(entry.status, entry.at);

  const mainKeys = PRE_ORDER_STATUS_ORDER.filter((key) => key !== "delayed" && key !== "cancelled_refunded");
  const currentIndex = mainKeys.indexOf(currentStatus as (typeof mainKeys)[number]);

  return PRE_ORDER_STATUS_ORDER.map((key) => {
    const meta = preOrderStatusMeta(key);
    const at = atByStatus.get(key) ?? null;
    const isException = key === "delayed" || key === "cancelled_refunded";
    let state: FulfilmentTimelineStep["state"];
    if (isException) {
      state = key === currentStatus || at !== null ? "exception" : "upcoming";
    } else if (key === currentStatus) {
      state = "current";
    } else if (at !== null) {
      state = "done";
    } else if (currentIndex >= 0 && mainKeys.indexOf(key) < currentIndex) {
      state = "done";
    } else {
      state = "upcoming";
    }
    return { key, label: meta.label, group: meta.group, state, at };
  });
}

/** Store-side message shown when Admin has not configured one. Factual only. */
export const PRE_ORDER_FALLBACK_MESSAGE =
  "We order this product from our overseas supplier after successful payment. " +
  "You will receive tracking information when your supplier order is dispatched.";

// ---------------------------------------------------------------------------
// Server-side checkout acknowledgement gate (Part 2.4). The frontend checkbox is
// UX only; this gate is what actually decides whether a payable order may be
// created, and the SQL function (migration 014) re-checks the same rules.
// ---------------------------------------------------------------------------

export interface PreOrderCheckoutLineInput {
  productId: string;
  variantId: string | null;
  /** Fulfilment state from the database row (readFulfilmentFromRow), never from the client. */
  fulfilment: ProductFulfilment | null;
}

export interface PreOrderAckInput {
  productId: string;
  variantId: string | null;
  acknowledged: boolean;
  ackText: string;
}

export interface PreOrderCheckoutGateResult {
  ok: boolean;
  code?: "ack_required" | "pre_order_unavailable" | "schema_unavailable";
  error?: string;
  payload?: {
    acknowledgements: Array<{
      product_id: string;
      variant_id: string | null;
      acknowledged: true;
      ackText: string;
    }>;
  };
}

export function parsePreOrderAckPayload(value: unknown): PreOrderAckInput[] {
  if (!value || typeof value !== "object") return [];
  const raw = (value as { acknowledgements?: unknown }).acknowledgements;
  if (!Array.isArray(raw)) return [];
  const acks: PreOrderAckInput[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.productId !== "string" || !record.productId.trim()) continue;
    const variantId =
      record.variantId === null || record.variantId === undefined
        ? null
        : typeof record.variantId === "string" && record.variantId.trim()
          ? record.variantId.trim()
          : null;
    acks.push({
      productId: record.productId.trim(),
      variantId,
      acknowledged: record.acknowledged === true,
      ackText: typeof record.ackText === "string" ? record.ackText : "",
    });
  }
  return acks;
}

export function validatePreOrderCheckout(
  lines: PreOrderCheckoutLineInput[],
  acks: PreOrderAckInput[],
  runtime: { supported: boolean; globalEnabled: boolean },
): PreOrderCheckoutGateResult {
  const preOrderLines = lines.filter((line) => line.fulfilment?.type === "PRE_ORDER");
  if (preOrderLines.length === 0) {
    // Pure in-stock orders keep the legacy flow byte-for-byte: no payload.
    return { ok: true };
  }
  if (!runtime.supported) {
    return {
      ok: false,
      code: "schema_unavailable",
      error:
        "Pre-Order checkout is not available yet, so this item cannot be ordered right now. Please remove it from your bag or contact us.",
    };
  }

  const acknowledgements: NonNullable<PreOrderCheckoutGateResult["payload"]>["acknowledgements"] = [];
  for (const line of preOrderLines) {
    const config = line.fulfilment?.preOrder ?? null;
    const valid =
      runtime.globalEnabled &&
      config !== null &&
      config.enabled &&
      config.estimateMinDays !== null &&
      config.estimateMaxDays !== null &&
      config.estimateMinDays > 0 &&
      config.estimateMaxDays >= config.estimateMinDays;
    if (!valid) {
      return {
        ok: false,
        code: "pre_order_unavailable",
        error: `This item is not available for Pre-Order right now (ID: ${line.productId}). Please remove it from your bag or contact us.`,
      };
    }
    const match = acks.find(
      (ack) =>
        ack.productId === line.productId &&
        (ack.variantId ?? null) === (line.variantId ?? null) &&
        ack.acknowledged &&
        ackTextValid(ack.ackText),
    );
    if (!match) {
      return {
        ok: false,
        code: "ack_required",
        error: `Please confirm the Pre-Order acknowledgement for item ${line.productId} before continuing.`,
      };
    }
    acknowledgements.push({
      product_id: line.productId,
      variant_id: line.variantId ?? null,
      acknowledged: true,
      // Canonical displayed text rebuilt from the product configuration - the
      // client's copy is never trusted or stored.
      ackText: buildPreOrderAckText(config!.estimateMinDays!, config!.estimateMaxDays!),
    });
  }
  return { ok: true, payload: { acknowledgements } };
}

function ackTextValid(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length >= 10 && trimmed.length <= 500;
}

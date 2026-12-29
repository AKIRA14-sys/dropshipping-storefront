/**
 * NEXTVO's single customer-facing pre-order contract. Database rows are mapped
 * here; components receive this normalized value, never raw database rows.
 * This module is isomorphic so client components can use the same guards.
 */

export type FulfilmentType = "in_stock" | "pre_order";

/** Legacy type names kept as aliases for external adapter imports. */
export type PreOrderInfo = PreorderInfo;
export type ProductFulfilment = {
  type: "IN_STOCK" | "PRE_ORDER";
  preOrder: {
    enabled: boolean;
    estimateMinDays: number | null;
    estimateMaxDays: number | null;
    message: string;
  } | null;
};

export interface PreorderInfo {
  fulfilmentType: FulfilmentType;
  /** The Admin per-product switch. Both this and the database type are required. */
  preorderEnabled: boolean;
  /** Configured calendar-day estimates — never hardcoded in UI. */
  minDeliveryDays: number | null;
  maxDeliveryDays: number | null;
  /** Public Admin message; never a supplier/internal note. */
  preorderMessage: string;
}

export interface PreorderRuntime {
  supported: boolean;
  /** True when a probe failed for a reason other than a known legacy schema. */
  schemaUnknown?: boolean;
  /** The type column exists, but the remaining normalized columns do not. */
  typeOnly?: boolean;
}

/**
 * Only public product configuration is selected. Supplier costs, source_data,
 * internal notes, and supplier shipping costs must never be added here.
 */
export const PRE_ORDER_PRODUCT_COLUMNS =
  "fulfilment_type, preorder_enabled, preorder_delivery_min_days, preorder_delivery_max_days, preorder_message";

/** Probe column used by detectPreOrderSupport() to activate the contract. */
export const PRE_ORDER_PROBE_COLUMN = "fulfilment_type";

/** Select only the contract columns that are safe for the detected schema. */
export function preOrderContractColumnsForRuntime(runtime: PreorderRuntime): string {
  if (runtime.supported || runtime.schemaUnknown === true) return PRE_ORDER_PRODUCT_COLUMNS;
  if (runtime.typeOnly === true) return PRE_ORDER_PROBE_COLUMN;
  return "";
}

/** Whether a fresh row must contain fulfilment evidence, rather than legacy in-stock data. */
export function preOrderContractRequired(runtime: PreorderRuntime): boolean {
  return runtime.supported || runtime.schemaUnknown === true || runtime.typeOnly === true;
}

/** Authoritative order/payment gates cannot treat a partial or unknown contract as legacy. */
export function isPreOrderSchemaIncomplete(runtime: PreorderRuntime): boolean {
  return !runtime.supported && (runtime.schemaUnknown === true || runtime.typeOnly === true);
}

/**
 * Whether a freshly selected row contains every key required by the detected
 * schema state. A supported schema must not accept a partial successful row as
 * legacy in-stock data; a type-only schema only requires its one known key.
 */
export function hasRequiredPreorderContract(
  row: Record<string, unknown>,
  runtime: PreorderRuntime,
): boolean {
  if (runtime.typeOnly === true && !runtime.supported && runtime.schemaUnknown !== true) {
    return Object.prototype.hasOwnProperty.call(row, PRE_ORDER_PROBE_COLUMN);
  }
  if (runtime.supported || runtime.schemaUnknown === true) {
    return PREORDER_ROW_KEYS.every((key) => Object.prototype.hasOwnProperty.call(row, key));
  }
  return true;
}

export const PRE_ORDER_DISCLOSURE =
  "Overseas shipping is included in the displayed product price. The applicable local delivery fee is payable separately when the order reaches NEXTVO in Nigeria.";
export const PRE_ORDER_PAYMENT_DISCLOSURE =
  "Payment is required to place a pre-order. Delivery estimates are not guaranteed dates.";

/** Fixed product-page explanations; estimates and Admin copy remain separate. */
export const PRE_ORDER_PRODUCT_PAGE_COPY = {
  sourcing:
    "This product is not currently stocked at NEXTVO. It will be sourced from our overseas supplier especially for you.",
  shipping: "Overseas shipping is already included in the displayed product price.",
  localDelivery:
    "When your order arrives at NEXTVO, you will only pay the applicable local delivery fee for delivery to your address.",
  market:
    "We offer pre-orders to help you access products that may be difficult to find in the Nigerian market.",
} as const;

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
 * migration 017's create_checkout_order.
 */
export function buildPreOrderAckText(minDays: number, maxDays: number): string {
  return (
    `I understand this is a Pre-Order product. It ships from overseas and estimated delivery ` +
    `takes ${minDays}–${maxDays} days (estimate, not a guaranteed date). ${PRE_ORDER_DISCLOSURE} ` +
    `${PRE_ORDER_PAYMENT_DISCLOSURE} Tracking information will be provided when available ` +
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

/** Map Admin's persisted status codes to the customer timeline vocabulary. */
const STATUS_ALIASES: Record<string, PreOrderStatusKey> = {
  preorder_confirmed: "pre_order_confirmed",
  waiting_to_order: "waiting_for_supplier",
  in_transit_from_china: "in_transit",
  arrived_in_nigeria: "arrived_nigeria",
  cancelled: "cancelled_refunded",
  refunded: "cancelled_refunded",
};

export function normalizePreOrderStatus(value: string): string {
  return STATUS_ALIASES[value] ?? value;
}

const STATUS_META: Record<string, Omit<PreOrderStatusMeta, "key">> = {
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
  pending: {
    label: "Awaiting Payment",
    group: "exception",
    description: "The pre-order snapshot has been captured; payment has not been verified.",
  },
  cancelled: {
    label: "Cancelled",
    group: "exception",
    description: "This pre-order was cancelled.",
  },
  refunded: {
    label: "Refunded",
    group: "exception",
    description: "This pre-order was refunded.",
  },
};

/** Safe lookup: Admin aliases and unknown/future statuses render honestly. */
export function preOrderStatusMeta(key: string): PreOrderStatusMeta {
  const known = STATUS_META[key] ?? STATUS_META[normalizePreOrderStatus(key)];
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

function nonNegativeInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  // Admin's foundation migration permits zero and only requires min <= max.
  // Keep that database contract instead of inventing Storefront-only limits.
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

const PREORDER_ROW_KEYS = [
  "fulfilment_type",
  "preorder_enabled",
  "preorder_delivery_min_days",
  "preorder_delivery_max_days",
  "preorder_message",
] as const;

/** True when a row actually carries any part of the Admin/database contract. */
export function hasPreorderContract(row: Record<string, unknown>): boolean {
  return PREORDER_ROW_KEYS.some((key) => Object.prototype.hasOwnProperty.call(row, key));
}

/**
 * Map only the actual Admin names. A missing contract on an older database is
 * legacy in-stock; an explicitly invalid contract is returned as null so the
 * caller can hide/reject the row rather than silently selling it as in-stock.
 */
export function readPreorderInfoFromRow(row: Record<string, unknown>): PreorderInfo | null {
  if (!hasPreorderContract(row)) return null;
  if (row.fulfilment_type === "in_stock") {
    return {
      fulfilmentType: "in_stock",
      preorderEnabled: false,
      minDeliveryDays: null,
      maxDeliveryDays: null,
      preorderMessage: "",
    };
  }
  if (row.fulfilment_type !== "pre_order") return null;
  return {
    fulfilmentType: "pre_order",
    preorderEnabled: row.preorder_enabled === true,
    minDeliveryDays: nonNegativeInteger(row.preorder_delivery_min_days),
    maxDeliveryDays: nonNegativeInteger(row.preorder_delivery_max_days),
    preorderMessage: typeof row.preorder_message === "string" ? row.preorder_message.trim() : "",
  };
}

/** Kept as a descriptive alias for callers that use fulfilment terminology. */
export const readFulfilmentFromRow = readPreorderInfoFromRow;

export function isActivePreorder(info: PreorderInfo | null | undefined): boolean {
  return info?.fulfilmentType === "pre_order" && info.preorderEnabled === true;
}

/** Historical order rows may predate the lowercase snapshot contract. */
export function isPreorderSnapshotType(value: unknown): boolean {
  return value === "pre_order" || value === "PRE_ORDER";
}

export function hasValidPreorderEstimate(info: PreorderInfo | null | undefined): boolean {
  if (info?.fulfilmentType !== "pre_order") return false;
  const min = info.minDeliveryDays;
  const max = info.maxDeliveryDays;
  return (
    min !== null &&
    min !== undefined &&
    max !== null &&
    max !== undefined &&
    Number.isSafeInteger(min) &&
    Number.isSafeInteger(max) &&
    min >= 0 &&
    max >= min
  );
}

/**
 * A pre-order is purchasable only with the exact lowercase database type,
 * preorder_enabled=true, a valid configured estimate, and a verified schema.
 * There is no global purchase switch in the Admin contract; the per-product
 * switch is authoritative. In-stock products use the normal stock checks.
 */
export function isPreOrderPurchasable(
  info: PreorderInfo | null | undefined,
  runtimeOrSupported: boolean | PreorderRuntime = true,
): boolean {
  if (info?.fulfilmentType === "in_stock") return true;
  if (!isActivePreorder(info) || !hasValidPreorderEstimate(info)) return false;
  const supported = typeof runtimeOrSupported === "boolean" ? runtimeOrSupported : runtimeOrSupported.supported;
  return supported;
}

/**
 * Whether a raw row is malformed and must not be shown or sold. A paused but
 * otherwise valid pre-order is identifiable, not malformed, and is handled by
 * the purchasability guard separately. Leftover estimate/message values on an
 * exact in_stock row are ignored by the row reader rather than activating a
 * pre-order; an inconsistent in_stock/enabled flag remains fail-closed.
 */
export function isInvalidPreorderRow(
  row: Record<string, unknown>,
  runtimeOrSupported: boolean | PreorderRuntime = true,
): boolean {
  if (!hasPreorderContract(row)) return false;
  if (row.fulfilment_type === "in_stock") return row.preorder_enabled === true;
  const info = readPreorderInfoFromRow(row);
  if (!info || info.fulfilmentType !== "pre_order" || !hasValidPreorderEstimate(info)) return true;
  const supported = typeof runtimeOrSupported === "boolean" ? runtimeOrSupported : runtimeOrSupported.supported;
  return !supported;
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
  // Supplier URLs are Admin/internal data. Customer rows may carry the tracking
  // number, but never turn that private URL into a customer-facing link.
  if (supplierNumber !== null) {
    records.push({
      kind: "supplier",
      label: "Supplier (Overseas)",
      number: supplierNumber,
      url: null,
      available: true,
    });
  }
  const localNumber = safeTrackingNumber(row.local_tracking_number ?? row.speedaf_tracking_number);
  const localUrl = safeTrackingUrl(row.local_tracking_url ?? row.speedaf_tracking_url);
  if (localNumber !== null || localUrl !== null) {
    records.push({
      kind: "speedaf",
      label: "Speedaf (Nigeria)",
      number: localNumber,
      url: localUrl,
      available: true,
    });
  }

  const history = readFulfilmentHistory(row.fulfilment_history ?? row.history);
  const latest = history.length ? history[history.length - 1]! : null;
  const currentStatus =
    typeof row.fulfilment_status === "string"
      ? row.fulfilment_status
      : typeof row.status === "string"
        ? row.status
        : null;
  const latestStatus = latest ? preOrderStatusMeta(latest.status).label : currentStatus ? preOrderStatusMeta(currentStatus).label : null;
  const storedUpdate =
    typeof row.tracking_updated_at === "string"
      ? row.tracking_updated_at
      : typeof row.last_verified_tracking_update === "string"
        ? row.last_verified_tracking_update
        : null;
  const lastUpdate = latest?.at ?? storedUpdate;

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
  for (const entry of history) atByStatus.set(normalizePreOrderStatus(entry.status), entry.at);

  const mainKeys = PRE_ORDER_STATUS_ORDER.filter((key) => key !== "delayed" && key !== "cancelled_refunded");
  const normalizedCurrentStatus = normalizePreOrderStatus(currentStatus);
  const currentIndex = mainKeys.indexOf(normalizedCurrentStatus as (typeof mainKeys)[number]);

  return PRE_ORDER_STATUS_ORDER.map((key) => {
    const meta = preOrderStatusMeta(key);
    const at = atByStatus.get(key) ?? null;
    const isException = key === "delayed" || key === "cancelled_refunded";
    let state: FulfilmentTimelineStep["state"];
    if (isException) {
      state = key === normalizedCurrentStatus || at !== null ? "exception" : "upcoming";
    } else if (key === normalizedCurrentStatus) {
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
// created, and the SQL function (migration 017) re-checks the same rules.
// ---------------------------------------------------------------------------

export interface PreOrderCheckoutLineInput {
  productId: string;
  variantId: string | null;
  /** Normalized server-side fulfilment state, never a client-supplied value. */
  info: PreorderInfo | null;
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
      minDeliveryDays: number;
      maxDeliveryDays: number;
    }>;
  };
}

export function parsePreOrderAckPayload(value: unknown): PreOrderAckInput[] {
  if (!value || typeof value !== "object") return [];
  const raw = (value as { acknowledgements?: unknown }).acknowledgements;
  if (!Array.isArray(raw)) return [];
  const acks: PreOrderAckInput[] = [];
  for (const entry of raw.slice(0, 25)) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.productId !== "string" || !record.productId.trim()) continue;
    const variantId =
      record.variantId === null || record.variantId === undefined
        ? null
        : typeof record.variantId === "string" && record.variantId.trim()
          ? record.variantId.trim()
          : "invalid";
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
  runtime: PreorderRuntime,
): PreOrderCheckoutGateResult {
  const preOrderLines = lines.filter((line) => line.info?.fulfilmentType === "pre_order");
  if (preOrderLines.length === 0) return { ok: true };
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
    const info = line.info!;
    if (!isPreOrderPurchasable(info, runtime)) {
      return {
        ok: false,
        code: "pre_order_unavailable",
        error: `This item is not available for Pre-Order right now (ID: ${line.productId}). Please remove it from your bag or contact us.`,
      };
    }
    const min = info.minDeliveryDays!;
    const max = info.maxDeliveryDays!;
    const canonicalText = buildPreOrderAckText(min, max);
    const match = acks.find(
      (ack) =>
        ack.productId === line.productId &&
        ack.variantId === line.variantId &&
        ack.acknowledged === true &&
        ack.ackText === canonicalText,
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
      variant_id: line.variantId,
      acknowledged: true,
      // The database configuration, not client text or client estimates, is
      // authoritative for both the displayed and persisted acknowledgement.
      ackText: canonicalText,
      minDeliveryDays: min,
      maxDeliveryDays: max,
    });
  }
  return { ok: true, payload: { acknowledgements } };
}

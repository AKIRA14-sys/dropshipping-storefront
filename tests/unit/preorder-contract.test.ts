import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPreOrderAckText,
  estimateDeliveryRange,
  formatDeliveryRange,
  isInvalidPreorderRow,
  isPreOrderPurchasable,
  PRE_ORDER_PRODUCT_COLUMNS,
  PRE_ORDER_STATUS_ORDER,
  preOrderStatusMeta,
  readPreorderInfoFromRow,
} from "@/lib/preorder-contract";

const enabledRow = {
  fulfilment_type: "pre_order",
  preorder_enabled: true,
  preorder_delivery_min_days: 14,
  preorder_delivery_max_days: 25,
  preorder_message: "Ordered after payment and shipped from overseas.",
};

const completeProbeRow = {
  fulfilment_type: "in_stock",
  preorder_enabled: false,
  preorder_delivery_min_days: null,
  preorder_delivery_max_days: null,
  preorder_message: "",
};

describe("pre-order delivery estimate calculation", () => {
  it("adds calendar days dynamically — spec example: Dec 18 + 14–25 days", () => {
    const range = estimateDeliveryRange(new Date("2026-12-18T10:00:00Z"), 14, 25);
    expect(range.start.toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(range.end.toISOString().slice(0, 10)).toBe("2027-01-12");
  });

  it("crosses month and year boundaries correctly", () => {
    const range = estimateDeliveryRange(new Date("2026-12-30T00:00:00Z"), 3, 5);
    expect(range.start.toISOString().slice(0, 10)).toBe("2027-01-02");
    expect(range.end.toISOString().slice(0, 10)).toBe("2027-01-04");
  });

  it("formats the range as an estimate, never a guarantee", () => {
    const label = formatDeliveryRange(estimateDeliveryRange(new Date("2026-12-18T10:00:00Z"), 14, 25));
    expect(label).toMatch(/estimated/i);
    expect(label).toContain("Jan");
    expect(label).toContain("not a guaranteed date");
  });
});

describe("pre-order acknowledgement text", () => {
  it("embeds the actual configured duration and required disclosures", () => {
    const text = buildPreOrderAckText(14, 25);
    expect(text).toContain("14–25 days");
    expect(text).toContain("Pre-Order");
    expect(text).toContain("ships from overseas");
    expect(text).toContain("Overseas shipping is included in the displayed product price");
    expect(text).toContain("local delivery fee is payable separately");
    expect(text).toContain("Payment is required");
    expect(text).toContain("Tracking information will be provided when available after supplier dispatch");
    expect(text.length).toBeLessThanOrEqual(500);
    const other = buildPreOrderAckText(7, 10);
    expect(other).toContain("7–10 days");
    expect(other).not.toContain("14–25");
  });
});

describe("fulfilment status vocabulary", () => {
  it("defines exactly the eleven customer-facing pre-order statuses in order", () => {
    expect(PRE_ORDER_STATUS_ORDER).toEqual([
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
    ]);
  });

  it("labels statuses honestly and groups supplier vs local progress", () => {
    expect(preOrderStatusMeta("pre_order_confirmed").label).toBe("Pre-Order Confirmed");
    expect(preOrderStatusMeta("in_transit").group).toBe("supplier");
    expect(preOrderStatusMeta("with_speedaf").group).toBe("local");
    expect(preOrderStatusMeta("delivered").group).toBe("done");
    expect(preOrderStatusMeta("delayed").group).toBe("exception");
    expect(preOrderStatusMeta("ordered_from_supplier").label).toBe("Ordered from Supplier");
  });
});

describe("normalized Admin/database row mapping — fail closed", () => {
  it("reads only the actual preorder_* database names", () => {
    const mapped = readPreorderInfoFromRow(enabledRow);
    expect(mapped).toEqual({
      fulfilmentType: "pre_order",
      preorderEnabled: true,
      minDeliveryDays: 14,
      maxDeliveryDays: 25,
      preorderMessage: "Ordered after payment and shipped from overseas.",
    });
    expect(isPreOrderPurchasable(mapped)).toBe(true);
  });

  it("keeps an untouched legacy row in-stock without inventing configuration", () => {
    expect(readPreorderInfoFromRow({ id: "p-1", name: "Camera" })).toBeNull();
  });

  it("does not activate uppercase legacy pre-order values", () => {
    const row = {
      ...enabledRow,
      fulfilment_type: "PRE_ORDER",
      pre_order_enabled: true,
      pre_order_estimate_min_days: 14,
      pre_order_estimate_max_days: 25,
    };
    expect(readPreorderInfoFromRow(row)).toBeNull();
    expect(isInvalidPreorderRow(row)).toBe(true);
    expect(isPreOrderPurchasable(readPreorderInfoFromRow(row))).toBe(false);
  });

  it("requires both the lowercase type and preorder_enabled=true for purchase", () => {
    const paused = readPreorderInfoFromRow({ ...enabledRow, preorder_enabled: false });
    expect(isPreOrderPurchasable(paused)).toBe(false);
    expect(isInvalidPreorderRow({ ...enabledRow, preorder_enabled: false })).toBe(false);
    expect(isInvalidPreorderRow({ ...enabledRow, fulfilment_type: "in_stock", preorder_enabled: true })).toBe(true);
  });

  it("never sells missing, inverted, negative, or non-integer estimates", () => {
    for (const row of [
      { ...enabledRow, preorder_delivery_min_days: null, preorder_delivery_max_days: null },
      { ...enabledRow, preorder_delivery_min_days: 30, preorder_delivery_max_days: 10 },
      { ...enabledRow, preorder_delivery_min_days: -1, preorder_delivery_max_days: 10 },
      { ...enabledRow, preorder_delivery_min_days: 1.5, preorder_delivery_max_days: 10 },
    ]) {
      const mapped = readPreorderInfoFromRow(row);
      expect(isPreOrderPurchasable(mapped)).toBe(false);
      expect(isInvalidPreorderRow(row)).toBe(true);
    }
  });

  it("accepts the zero and large ranges permitted by Admin", () => {
    for (const [minDeliveryDays, maxDeliveryDays] of [[0, 10], [14, 181]]) {
      const mapped = readPreorderInfoFromRow({
        ...enabledRow,
        preorder_delivery_min_days: minDeliveryDays,
        preorder_delivery_max_days: maxDeliveryDays,
      });
      expect(isPreOrderPurchasable(mapped)).toBe(true);
      expect(isInvalidPreorderRow({ ...enabledRow, preorder_delivery_min_days: minDeliveryDays, preorder_delivery_max_days: maxDeliveryDays })).toBe(false);
    }
  });

  it("uses a saved custom estimate rather than a hardcoded window", () => {
    const mapped = readPreorderInfoFromRow({
      ...enabledRow,
      preorder_delivery_min_days: 7,
      preorder_delivery_max_days: 10,
      preorder_message: "",
    });
    expect(mapped?.minDeliveryDays).toBe(7);
    expect(mapped?.maxDeliveryDays).toBe(10);
    expect(isPreOrderPurchasable(mapped)).toBe(true);
    expect(buildPreOrderAckText(mapped!.minDeliveryDays!, mapped!.maxDeliveryDays!)).toContain("7–10 days");
  });

  it("allows an explicitly in-stock row but rejects inconsistent enablement", () => {
    const mapped = readPreorderInfoFromRow({ fulfilment_type: "in_stock", preorder_enabled: false });
    expect(mapped?.fulfilmentType).toBe("in_stock");
    expect(isPreOrderPurchasable(mapped)).toBe(true);
    expect(isInvalidPreorderRow({ fulfilment_type: "in_stock", preorder_enabled: true })).toBe(true);
  });

  it("requires a verified schema but has no global purchase switch", () => {
    const mapped = readPreorderInfoFromRow(enabledRow);
    expect(isPreOrderPurchasable(mapped, { supported: true })).toBe(true);
    expect(isPreOrderPurchasable(mapped, { supported: false })).toBe(false);
  });
});

describe("schema detection probe", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("reports not-ready for a known legacy schema", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: () => ({
            limit: () =>
              Promise.resolve({
                data: null,
                error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
              }),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { detectPreOrderSupport, getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(detectPreOrderSupport()).resolves.toBe(false);
    await expect(getPreOrderRuntime()).resolves.toEqual({ supported: false });
  });

  it("recognizes a PostgREST schema-cache miss as the legacy schema", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: () => ({
            limit: () =>
              Promise.resolve({
                data: null,
                error: {
                  message: "Could not find the 'fulfilment_type' column of 'products' in the schema cache",
                  code: "PGRST204",
                },
              }),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(getPreOrderRuntime({ fresh: true })).resolves.toEqual({ supported: false });
  });

  it("reports ready when the probe query succeeds", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: () => ({
            limit: () => Promise.resolve({ data: [completeProbeRow], error: null }),
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: { preorder_enabled: true }, error: null }),
            }),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { detectPreOrderSupport, getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(detectPreOrderSupport()).resolves.toBe(true);
    await expect(getPreOrderRuntime()).resolves.toEqual({ supported: true });
  });

  it("verifies every normalized column and marks a partial schema type-only", async () => {
    const selects: string[] = [];
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: (columns: string) => {
            selects.push(columns);
            return {
              limit: () =>
                Promise.resolve(
                  columns === "fulfilment_type"
                    ? { data: [{ fulfilment_type: "pre_order" }], error: null }
                    : {
                        data: null,
                        error: {
                          message: 'column "preorder_enabled" does not exist',
                          code: "42703",
                        },
                      },
                ),
            };
          },
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(getPreOrderRuntime()).resolves.toEqual({
      supported: false,
      typeOnly: true,
    });
    expect(selects).toEqual(["fulfilment_type", PRE_ORDER_PRODUCT_COLUMNS]);
  });

  it("fails closed when a successful probe omits a normalized column", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: (table: string) => ({
          select: (columns: string) => ({
            limit: () =>
              Promise.resolve(
                table === "products" && columns === PRE_ORDER_PRODUCT_COLUMNS
                  ? { data: [{ fulfilment_type: "in_stock" }], error: null }
                  : { data: [completeProbeRow], error: null },
              ),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(getPreOrderRuntime()).resolves.toEqual({
      supported: false,
      schemaUnknown: true,
    });
  });

  it("reprobes authoritative order gates after a cached legacy result", async () => {
    let legacy = true;
    const selects: string[] = [];
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: (columns: string) => {
            selects.push(columns);
            return {
              limit: () =>
                Promise.resolve(
                  legacy
                    ? {
                        data: null,
                        error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
                      }
                    : { data: [completeProbeRow], error: null },
                ),
            };
          },
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(getPreOrderRuntime()).resolves.toEqual({ supported: false });
    legacy = false;
    // The ordinary catalogue probe remains cached.
    await expect(getPreOrderRuntime()).resolves.toEqual({ supported: false });
    await expect(getPreOrderRuntime({ fresh: true })).resolves.toEqual({ supported: true });
    expect(selects).toHaveLength(3);
  });

  it("does not mistake missing public configuration for a legacy schema", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => null,
      isSupabaseConfigured: () => false,
    }));
    const { getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(getPreOrderRuntime({ fresh: true })).resolves.toEqual({
      supported: false,
      schemaUnknown: true,
    });
  });

  it("marks an unknown probe failure instead of treating it as legacy", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: () => ({
            limit: () => Promise.resolve({ data: null, error: { message: "permission denied", code: "42501" } }),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { getPreOrderRuntime } = await import("@/lib/preorder-support");
    await expect(getPreOrderRuntime()).resolves.toEqual({
      supported: false,
      schemaUnknown: true,
    });
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPreOrderAckText,
  estimateDeliveryRange,
  formatDeliveryRange,
  isPreOrderPurchasable,
  PRE_ORDER_STATUS_ORDER,
  preOrderStatusMeta,
  readFulfilmentFromRow,
  type ProductFulfilment,
} from "@/lib/preorder-contract";

describe("pre-order delivery estimate calculation (Part 2.2)", () => {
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
  });
});

describe("pre-order acknowledgement text (Part 2.4)", () => {
  it("embeds the actual configured duration — never a hardcoded number", () => {
    const text = buildPreOrderAckText(14, 25);
    expect(text).toContain("14–25 days");
    expect(text).toContain("Pre-Order");
    expect(text).toContain("ships from overseas");
    expect(text).toContain("Tracking information will be provided when available after supplier dispatch");
    const other = buildPreOrderAckText(7, 10);
    expect(other).toContain("7–10 days");
    expect(other).not.toContain("14–25");
  });
});

describe("fulfilment status vocabulary (Part 3.1)", () => {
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

describe("fulfilment row mapping — fail closed (Parts 1.3–1.4)", () => {
  it("reads configured pre-order fields from a product row", () => {
    const info = readFulfilmentFromRow({
      fulfilment_type: "PRE_ORDER",
      pre_order_enabled: true,
      pre_order_estimate_min_days: 14,
      pre_order_estimate_max_days: 25,
      pre_order_message: "Ordered from our overseas supplier after payment.",
    });
    expect(info.type).toBe("PRE_ORDER");
    expect(info.preOrder?.estimateMinDays).toBe(14);
    expect(info.preOrder?.estimateMaxDays).toBe(25);
    expect(info.preOrder?.message).toContain("overseas supplier");
  });

  it("treats rows without the contract columns as legacy in-stock", () => {
    const info = readFulfilmentFromRow({ id: "p-1", name: "Camera" });
    expect(info.type).toBe("IN_STOCK");
    expect(info.preOrder).toBeNull();
  });

  it("never sells a PRE_ORDER product whose estimates are invalid", () => {
    const broken: ProductFulfilment = readFulfilmentFromRow({
      fulfilment_type: "PRE_ORDER",
      pre_order_enabled: true,
      pre_order_estimate_min_days: null,
      pre_order_estimate_max_days: null,
      pre_order_message: "",
    });
    expect(isPreOrderPurchasable(broken)).toBe(false);
    const inverted = readFulfilmentFromRow({
      fulfilment_type: "PRE_ORDER",
      pre_order_enabled: true,
      pre_order_estimate_min_days: 30,
      pre_order_estimate_max_days: 10,
    });
    expect(isPreOrderPurchasable(inverted)).toBe(false);
  });

  it("respects the per-product and disabled states", () => {
    expect(
      isPreOrderPurchasable(
        readFulfilmentFromRow({
          fulfilment_type: "PRE_ORDER",
          pre_order_enabled: false,
          pre_order_estimate_min_days: 14,
          pre_order_estimate_max_days: 25,
        }),
      ),
    ).toBe(false);
  });
});

describe("schema detection probe (integration adapter)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("reports not-ready when the contract columns are missing (today's database)", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: () => ({
            limit: () => ({
              then: (onFulfilled: (v: unknown) => unknown) =>
                Promise.resolve({
                  data: null,
                  error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
                }).then(onFulfilled),
            }),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { detectPreOrderSupport } = await import("@/lib/preorder-support");
    await expect(detectPreOrderSupport()).resolves.toBe(false);
  });

  it("reports ready when the probe query succeeds", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      getSupabaseServerClient: () => ({
        from: () => ({
          select: () => ({
            limit: () => ({
              then: (onFulfilled: (v: unknown) => unknown) =>
                Promise.resolve({ data: [{ fulfilment_type: "IN_STOCK" }], error: null }).then(onFulfilled),
            }),
          }),
        }),
      }),
      isSupabaseConfigured: () => true,
    }));
    const { detectPreOrderSupport } = await import("@/lib/preorder-support");
    await expect(detectPreOrderSupport()).resolves.toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildFulfilmentTimeline,
  readFulfilmentHistory,
  TRACKING_FALLBACK_TEXT,
  trackingDisplayFor,
} from "@/lib/preorder-contract";

describe("tracking display from real records only (Part 3.2)", () => {
  it("uses the exact fallback text when no tracking exists - never fabricated", () => {
    const display = trackingDisplayFor({ fulfilment_history: [] });
    expect(display.available).toBe(false);
    expect(display.records).toHaveLength(0);
    expect(TRACKING_FALLBACK_TEXT).toBe(
      "Tracking information is not available yet. We will update your order when your supplier dispatches the product.",
    );
  });

  it("distinguishes the overseas supplier from Nigerian last-mile (Speedaf)", () => {
    const supplier = trackingDisplayFor({
      supplier_tracking_number: "SF123456789CN",
      supplier_tracking_url: "https://track.example.com/SF123456789CN",
      fulfilment_history: [{ status: "in_transit", at: "2026-12-20T09:00:00Z" }],
    });
    expect(supplier.available).toBe(true);
    expect(supplier.records[0]!.kind).toBe("supplier");
    expect(supplier.records[0]!.label).toBe("Supplier (Overseas)");
    expect(supplier.records[0]!.number).toBe("SF123456789CN");
    expect(supplier.records[0]!.url).toBeNull();
    expect(supplier.latestStatus).toContain("In Transit");

    const both = trackingDisplayFor({
      supplier_tracking_number: "SF123",
      supplier_tracking_url: null,
      local_tracking_number: "SDF-998877",
      local_tracking_url: "https://speedaf.example/track/SDF-998877",
      fulfilment_history: [{ status: "with_speedaf", at: "2027-01-05T12:00:00Z" }],
    });
    expect(both.records.map((record) => record.kind)).toEqual(["supplier", "speedaf"]);
    expect(both.records[1]!.label).toBe("Speedaf (Nigeria)");
    expect(both.latestStatus).toContain("Speedaf");
  });

  it("never exposes a supplier URL even when a customer row contains one", () => {
    const display = trackingDisplayFor({
      supplier_tracking_number: "SF123",
      supplier_tracking_url: "https://track.example.com/private",
    });
    expect(display.records).toHaveLength(1);
    expect(display.records[0]!.number).toBe("SF123");
    expect(display.records[0]!.url).toBeNull();
  });

  it("never shows a non-URL as a tracking link", () => {
    const display = trackingDisplayFor({
      supplier_tracking_number: "NOT-A-URL",
      supplier_tracking_url: "javascript:alert(1)",
      local_tracking_number: "SDF-1",
      local_tracking_url: "not a url at all",
      fulfilment_history: [],
    });
    // Numbers are shown as text; dangerous/invalid URLs are dropped entirely
    expect(display.records.map((record) => record.url)).toEqual([null, null]);
    expect(display.records[0]!.number).toBe("NOT-A-URL");
    expect(display.available).toBe(true);
  });

  it("reports the latest verified status and its timestamp from history", () => {
    const display = trackingDisplayFor({
      supplier_tracking_number: "SF123",
      supplier_tracking_url: null,
      tracking_updated_at: "2026-12-28T10:30:00Z",
      fulfilment_history: [
        { status: "pre_order_confirmed", at: "2026-12-12T10:00:00Z" },
        { status: "in_transit", at: "2026-12-28T10:30:00Z" },
      ],
    });
    expect(display.latestStatus).toContain("In Transit");
    expect(display.lastUpdate).toBe("2026-12-28T10:30:00Z");
  });
});

describe("visual fulfilment timeline from actual status history (Part 3.1)", () => {
  it("marks reached steps done and the current step current", () => {
    const history = readFulfilmentHistory([
      { status: "pending", at: "2026-12-12T10:00:00Z" },
      { status: "pre_order_confirmed", at: "2026-12-12T10:05:00Z" },
      { status: "waiting_for_supplier", at: "2026-12-13T08:00:00Z" },
    ]);
    const timeline = buildFulfilmentTimeline(history, "waiting_for_supplier");
    const confirmed = timeline.find((step) => step.key === "pre_order_confirmed");
    const waiting = timeline.find((step) => step.key === "waiting_for_supplier");
    const transit = timeline.find((step) => step.key === "in_transit");
    expect(confirmed?.state).toBe("done");
    expect(confirmed?.at).toBe("2026-12-12T10:05:00Z");
    expect(waiting?.state).toBe("current");
    expect(transit?.state).toBe("upcoming");
  });

  it("carries the delay notice when the order is delayed", () => {
    const timeline = buildFulfilmentTimeline(
      readFulfilmentHistory([{ status: "delayed", at: "2027-01-02T00:00:00Z" }]),
      "delayed",
    );
    const delayStep = timeline.find((step) => step.key === "delayed");
    expect(delayStep?.state).toBe("exception");
    expect(delayStep?.at).toBe("2027-01-02T00:00:00Z");
  });

  it("keeps the order of all 11 real statuses and never invents steps", () => {
    const timeline = buildFulfilmentTimeline([], "pre_order_confirmed");
    const keys = timeline.map((step) => step.key);
    expect(keys).toContain("ordered_from_supplier");
    expect(keys).toContain("arrived_nigeria");
    expect(keys).toContain("out_for_delivery");
    expect(keys).toContain("delivered");
    expect(keys).toContain("cancelled_refunded");
    expect(keys).toHaveLength(11);
  });
});

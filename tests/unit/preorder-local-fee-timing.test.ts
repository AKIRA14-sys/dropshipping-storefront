import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { splitCheckoutDeliveryQuotes } from "@/lib/shipping";
import type { ShippingZone } from "@/types/shipping";

const zones: ShippingZone[] = [
  {
    id: "zone-oyo",
    name: "Oyo",
    slug: "oyo",
    country_code: "NG",
    states: ["Oyo"],
    is_fallback: false,
    fee_ngn: 1500,
    free_shipping_threshold_ngn: 50000,
    estimated_days_min: 0,
    estimated_days_max: 1,
    delivery_note: "",
    display_order: 10,
  },
  {
    id: "zone-fallback",
    name: "Nationwide",
    slug: "nationwide",
    country_code: "NG",
    states: [],
    is_fallback: true,
    fee_ngn: 3000,
    free_shipping_threshold_ngn: null,
    estimated_days_min: 2,
    estimated_days_max: 5,
    delivery_note: "",
    display_order: 99,
  },
];

const migrationPath = path.join(process.cwd(), "supabase/migrations/018_preorder_local_fee_timing.sql");

describe("pre-order local delivery fee timing (storefront quotes)", () => {
  it("does not charge a checkout delivery fee for a pure pre-order cart", () => {
    const split = splitCheckoutDeliveryQuotes(zones, "Lagos", 0, 80000, "NG");
    expect(split.inStockQuote).toBeNull();
    expect(split.preOrderQuote?.feeNgn).toBe(3000);
  });

  it("charges only the in-stock parcel at checkout in a mixed cart", () => {
    const split = splitCheckoutDeliveryQuotes(zones, "Oyo", 20000, 80000, "NG");
    expect(split.inStockQuote?.feeNgn).toBe(1500);
    expect(split.preOrderQuote?.feeNgn).toBe(0);
    expect(split.preOrderQuote?.isFreeShipping).toBe(true);
  });

  it("evaluates each parcel's free-shipping threshold on its own subtotal", () => {
    const split = splitCheckoutDeliveryQuotes(zones, "Oyo", 20000, 60000, "NG");
    expect(split.inStockQuote?.isFreeShipping).toBe(false);
    expect(split.inStockQuote?.feeNgn).toBe(1500);
    expect(split.preOrderQuote?.isFreeShipping).toBe(true);
  });

  it("returns no quotes for an empty cart", () => {
    const split = splitCheckoutDeliveryQuotes(zones, "Oyo", 0, 0, "NG");
    expect(split.inStockQuote).toBeNull();
    expect(split.preOrderQuote).toBeNull();
  });
});

describe("migration 018 local fee timing (static)", () => {
  const sql = readFileSync(migrationPath, "utf8");

  it("adds the deferred fee column with a non-negative check", () => {
    expect(sql).toMatch(/add column if not exists preorder_local_delivery_fee_ngn numeric\(12,2\) not null default 0/);
    expect(sql).toMatch(/check \(preorder_local_delivery_fee_ngn >= 0\)/);
  });

  it("splits the subtotal by fulfilment and charges only the in-stock parcel", () => {
    expect(sql).toMatch(/filter \(where f\.fulfilment_type = 'pre_order'\)/);
    expect(sql).toMatch(/filter \(where f\.fulfilment_type is distinct from 'pre_order'\)/);
    expect(sql).toMatch(/v_shipping_fee := case\s+when v_in_stock_subtotal > 0/);
  });

  it("keeps the deferred pre-order fee out of the initial total", () => {
    expect(sql).toMatch(/v_total := round\(greatest\(v_subtotal - v_discount, 0\) \+ v_shipping_fee, 2\);/);
    expect(sql).not.toMatch(/v_total := [^;]*v_deferred_preorder_fee/);
    expect(sql).toMatch(/preorder_local_delivery_fee_ngn = v_deferred_preorder_fee/);
  });

  it("does not touch the finalizer, webhook-owned payment functions, or birthday credit scope", () => {
    expect(sql).not.toMatch(/create or replace function public\.finalize_paid_paystack_order/);
    expect(sql).not.toMatch(/create or replace function public\.record_verified_paystack_payment/);
    expect(sql).toMatch(/v_discount := least\(round\(\(v_credit->>'amount_ngn'\)::numeric, 2\), v_subtotal\);/);
  });
});

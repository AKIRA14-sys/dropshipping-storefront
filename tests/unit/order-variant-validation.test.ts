import { describe, expect, it } from "vitest";
import { validateOrderLines } from "@/lib/order-variant-validation";

/**
 * Minimal fake of the Supabase admin client. It supports exactly the one query
 * shape validateOrderLines issues: .from("products").select(...).in(...).
 */
function fakeAdmin(
  rows: Record<string, unknown>[],
  options: { error?: boolean; onSelect?: (select: string) => void } = {},
) {
  return {
    from() {
      return {
        select(select: string) {
          options.onSelect?.(select);
          return {
            in: async (_column: string, ids: string[]) => {
              if (options.error) return { data: null, error: { message: "boom" } };
              return { data: rows.filter((row) => ids.includes(String(row.id))), error: null };
            },
          };
        },
      };
    },
  } as never;
}

const SNEAKER_ROW = {
  id: "p1",
  name: "Men's Casual Sneakers",
  price_ngn: 18000,
  currency_code: "NGN",
  stock_quantity: 50,
  active: true,
  categories: { active: true },
  product_variants: [
    {
      id: "v-black-42",
      label: "Black / 42",
      sku: "SNK-BLK-42",
      options: { colour: "Black", size: "42" },
      price_ngn: null,
      stock_quantity: 8,
      active: true,
    },
    {
      id: "v-white-42",
      label: "White / 42",
      sku: "SNK-WHT-42",
      options: { colour: "White", size: "42" },
      price_ngn: null,
      stock_quantity: 0,
      active: true,
    },
    {
      id: "v-retired",
      label: "Retired",
      sku: "SNK-OLD",
      options: { colour: "Pink", size: "42" },
      price_ngn: null,
      stock_quantity: 9,
      active: false,
    },
  ],
};

const PLAIN_ROW = {
  id: "p2",
  name: "Rechargeable Fan",
  price_ngn: 21000,
  currency_code: "NGN",
  stock_quantity: 4,
  active: true,
  categories: { active: true },
  product_variants: [],
};

describe("server-side order variant validation", () => {
  it("accepts a valid variant and reads the price from the database", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "p1", variant_id: "v-black-42", quantity: 2 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines[0]).toMatchObject({
      variant_label: "Black · 42",
      sku: "SNK-BLK-42",
      unit_price_ngn: 18000,
      line_total_ngn: 36000,
    });
    expect(result.subtotalNgn).toBe(36000);
  });

  it("uses a variant price override when set", async () => {
    const priced = structuredClone(SNEAKER_ROW);
    (priced.product_variants[0] as { price_ngn: number | null }).price_ngn = 22500;
    const result = await validateOrderLines(fakeAdmin([priced]), [
      { product_id: "p1", variant_id: "v-black-42", quantity: 2 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines[0].unit_price_ngn).toBe(22500);
    expect(result.subtotalNgn).toBe(45000);
  });

  it("rejects a product that has variants when no variant is supplied", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "p1", variant_id: null, quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("missing_variant");
    expect(result.failure.error).toContain("Men's Casual Sneakers");
    expect(result.failure.error).toMatch(/choose the available options/i);
  });

  it("rejects a sold-out combination", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "p1", variant_id: "v-white-42", quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("insufficient_stock");
    expect(result.failure.error).toMatch(/just sold out/i);
    expect(result.failure.error).toContain("White · 42");
  });

  it("rejects a deactivated combination", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "p1", variant_id: "v-retired", quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("variant_inactive");
  });

  it("rejects a variant id that belongs to another product", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "p1", variant_id: "not-mine", quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("variant_invalid");
  });

  it("rejects quantity above variant stock", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "p1", variant_id: "v-black-42", quantity: 9 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("insufficient_stock");
    expect(result.failure.error).toMatch(/Only 8 left/i);
  });

  it("accepts a product without variants and checks product stock", async () => {
    const ok = await validateOrderLines(fakeAdmin([PLAIN_ROW]), [
      { product_id: "p2", variant_id: null, quantity: 4 },
    ]);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.lines[0]).toMatchObject({ variant_id: null, variant_label: null, sku: null });
    expect(ok.subtotalNgn).toBe(84000);

    const tooMany = await validateOrderLines(fakeAdmin([PLAIN_ROW]), [
      { product_id: "p2", variant_id: null, quantity: 5 },
    ]);
    expect(tooMany.ok).toBe(false);
    if (tooMany.ok) return;
    expect(tooMany.failure.code).toBe("insufficient_stock");
  });

  it("rejects an unknown or inactive product", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW]), [
      { product_id: "ghost", variant_id: null, quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("product_unavailable");

    const inactive = structuredClone(SNEAKER_ROW);
    inactive.active = false;
    const inactiveResult = await validateOrderLines(fakeAdmin([inactive]), [
      { product_id: "p1", variant_id: "v-black-42", quantity: 1 },
    ]);
    expect(inactiveResult.ok).toBe(false);
    if (inactiveResult.ok) return;
    expect(inactiveResult.failure.code).toBe("product_unavailable");
  });

  it("rejects a non-NGN product", async () => {
    const usd = structuredClone(PLAIN_ROW);
    usd.currency_code = "USD";
    const result = await validateOrderLines(fakeAdmin([usd]), [
      { product_id: "p2", variant_id: null, quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("currency_unsupported");
  });

  it("totals a mixed bag correctly", async () => {
    const result = await validateOrderLines(fakeAdmin([SNEAKER_ROW, PLAIN_ROW]), [
      { product_id: "p1", variant_id: "v-black-42", quantity: 1 },
      { product_id: "p2", variant_id: null, quantity: 2 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines).toHaveLength(2);
    expect(result.subtotalNgn).toBe(18000 + 42000);
  });

  it("fails safely when the catalogue cannot be read", async () => {
    const result = await validateOrderLines(fakeAdmin([], { error: true }), [
      { product_id: "p1", variant_id: "v-black-42", quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.error).toMatch(/try again/i);
  });

  describe("fresh fulfilment contract", () => {
    const runtime = { supported: true };
    const preOrderRow = {
      ...PLAIN_ROW,
      stock_quantity: 0,
      fulfilment_type: "pre_order",
      preorder_enabled: true,
      preorder_delivery_min_days: 14,
      preorder_delivery_max_days: 25,
      preorder_message: "",
    };

    it("keeps ordinary legacy in-stock validation on the base select", async () => {
      let select = "";
      const result = await validateOrderLines(
        fakeAdmin([PLAIN_ROW], { onSelect: (value) => (select = value) }),
        [{ product_id: "p2", variant_id: null, quantity: 1 }],
      );
      expect(result.ok).toBe(true);
      expect(select).not.toContain("fulfilment_type");
      expect(select).not.toContain("preorder_enabled");
    });

    it("fails closed without querying on a partial type-only schema", async () => {
      let queried = false;
      const result = await validateOrderLines(
        fakeAdmin(
          [{ ...PLAIN_ROW, fulfilment_type: "pre_order" }],
          { onSelect: () => (queried = true) },
        ),
        [{ product_id: "p2", variant_id: null, quantity: 1 }],
        { preOrderRuntime: { supported: false, typeOnly: true } },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("product_unavailable");
      expect(queried).toBe(false);
    });

    it("fails closed without querying when the schema state is unknown", async () => {
      let queried = false;
      const result = await validateOrderLines(
        fakeAdmin([PLAIN_ROW], { onSelect: () => (queried = true) }),
        [{ product_id: "p2", variant_id: null, quantity: 1 }],
        { preOrderRuntime: { supported: false, schemaUnknown: true } },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("product_unavailable");
      expect(queried).toBe(false);
    });

    it("does not let the pre-order stock exemption bypass the 20-unit cap", async () => {
      const result = await validateOrderLines(
        fakeAdmin([preOrderRow]),
        [{ product_id: "p2", variant_id: null, quantity: 21 }],
        { preOrderRuntime: runtime },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("invalid_quantity");
    });

    it("allows a valid zero-stock pre-order to bypass physical stock only", async () => {
      const result = await validateOrderLines(
        fakeAdmin([preOrderRow]),
        [{ product_id: "p2", variant_id: null, quantity: 2 }],
        { preOrderRuntime: runtime },
      );
      expect(result.ok).toBe(true);
    });

    it("rejects a partial successful contract response instead of treating it as in-stock", async () => {
      const result = await validateOrderLines(
        fakeAdmin([{ ...PLAIN_ROW, fulfilment_type: "in_stock" }]),
        [{ product_id: "p2", variant_id: null, quantity: 1 }],
        { preOrderRuntime: runtime },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("product_unavailable");
    });

    it("rejects uppercase legacy product types instead of treating them as in-stock", async () => {
      const result = await validateOrderLines(
        fakeAdmin([{ ...preOrderRow, fulfilment_type: "PRE_ORDER" }]),
        [{ product_id: "p2", variant_id: null, quantity: 1 }],
        { preOrderRuntime: runtime },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("pre_order_unavailable");
    });

    it("rejects disabled and invalid pre-order configuration", async () => {
      for (const row of [
        { ...preOrderRow, preorder_enabled: false },
        { ...preOrderRow, preorder_delivery_min_days: 30, preorder_delivery_max_days: 10 },
        { ...preOrderRow, preorder_delivery_min_days: null, preorder_delivery_max_days: null },
      ]) {
        const result = await validateOrderLines(
          fakeAdmin([row]),
          [{ product_id: "p2", variant_id: null, quantity: 1 }],
          { preOrderRuntime: runtime },
        );
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.failure.code).toBe("pre_order_unavailable");
      }
    });

    it("still applies physical stock checks to an ordinary in-stock row", async () => {
      const result = await validateOrderLines(
        fakeAdmin([
          {
            ...PLAIN_ROW,
            fulfilment_type: "in_stock",
            preorder_enabled: false,
            preorder_delivery_min_days: null,
            preorder_delivery_max_days: null,
            preorder_message: null,
          },
        ]),
        [{ product_id: "p2", variant_id: null, quantity: 5 }],
        { preOrderRuntime: runtime },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("insufficient_stock");
    });
  });
});

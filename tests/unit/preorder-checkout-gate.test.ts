import { describe, expect, it } from "vitest";
import {
  buildPreOrderAckText,
  validatePreOrderCheckout,
  type PreOrderAckInput,
  type PreOrderCheckoutLineInput,
} from "@/lib/preorder-contract";

const baseFulfilment = {
  type: "PRE_ORDER" as const,
  preOrder: { enabled: true, estimateMinDays: 14, estimateMaxDays: 25, message: "" },
};

const preOrderLine: PreOrderCheckoutLineInput = {
  productId: "22222222-2222-4222-8222-222222222222",
  variantId: null,
  fulfilment: baseFulfilment,
};

const inStockLine: PreOrderCheckoutLineInput = {
  productId: "33333333-3333-4333-8333-333333333333",
  variantId: null,
  fulfilment: { type: "IN_STOCK", preOrder: null },
};

const runtimeWithSchema = { supported: true, globalEnabled: true };
const runtimeNoSchema = { supported: false, globalEnabled: true };

function ackFor(
  line: PreOrderCheckoutLineInput,
  overrides: Partial<PreOrderAckInput> = {},
): PreOrderAckInput {
  return {
    productId: line.productId,
    variantId: line.variantId,
    acknowledged: true,
    ackText: buildPreOrderAckText(14, 25),
    ...overrides,
  };
}

describe("server-side pre-order acknowledgement gate (Part 2.4)", () => {
  it("passes in-stock-only orders untouched, with no pre-order payload", () => {
    const result = validatePreOrderCheckout([inStockLine], [], runtimeNoSchema);
    expect(result.ok).toBe(true);
    expect(result.payload).toBeUndefined();
  });

  it("requires a matching acknowledgement for every pre-order line", () => {
    const result = validatePreOrderCheckout([preOrderLine, inStockLine], [], runtimeWithSchema);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("ack_required");
    expect(result.error).toContain(preOrderLine.productId);
  });

  it("rejects an unticked acknowledgement", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine],
      [ackFor(preOrderLine, { acknowledged: false })],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("ack_required");
  });

  it("rejects acknowledgement text that is too short to be the displayed text", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine],
      [ackFor(preOrderLine, { ackText: "ok" })],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("ack_required");
  });

  it("rejects a mismatched variant acknowledgement", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine],
      [ackFor(preOrderLine, { variantId: "99999999-9999-4999-8999-999999999999" })],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("ack_required");
  });

  it("accepts a valid acknowledgement and emits the canonical displayed text", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine, inStockLine],
      [ackFor(preOrderLine)],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(true);
    expect(result.payload?.acknowledgements).toHaveLength(1);
    const entry = result.payload!.acknowledgements[0]!;
    expect(entry.product_id).toBe(preOrderLine.productId);
    expect(entry.acknowledged).toBe(true);
    // Server-owned canonical text, never client-supplied text
    expect(entry.ackText).toBe(buildPreOrderAckText(14, 25));
  });

  it("fails closed when pre-order lines exist but the database schema is not applied yet", () => {
    const result = validatePreOrderCheckout([preOrderLine], [ackFor(preOrderLine)], runtimeNoSchema);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("schema_unavailable");
  });

  it("fails closed when the global Admin kill switch is off", () => {
    const result = validatePreOrderCheckout([preOrderLine], [ackFor(preOrderLine)], {
      supported: true,
      globalEnabled: false,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("pre_order_unavailable");
  });

  it("fails closed for a pre-order line with invalid estimate configuration", () => {
    const result = validatePreOrderCheckout(
      [
        {
          ...preOrderLine,
          fulfilment: {
            type: "PRE_ORDER",
            preOrder: { enabled: true, estimateMinDays: 30, estimateMaxDays: 10, message: "" },
          },
        },
      ],
      [ackFor(preOrderLine)],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("pre_order_unavailable");
  });
});

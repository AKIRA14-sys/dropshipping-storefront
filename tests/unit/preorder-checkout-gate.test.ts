import { describe, expect, it } from "vitest";
import {
  buildPreOrderAckText,
  validatePreOrderCheckout,
  type PreOrderAckInput,
  type PreOrderCheckoutLineInput,
  type PreorderInfo,
} from "@/lib/preorder-contract";

const baseInfo: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "",
};

const preOrderLine: PreOrderCheckoutLineInput = {
  productId: "22222222-2222-4222-8222-222222222222",
  variantId: null,
  info: baseInfo,
};

const inStockLine: PreOrderCheckoutLineInput = {
  productId: "33333333-3333-4333-8333-333333333333",
  variantId: null,
  info: null,
};

const runtimeWithSchema = { supported: true };
const runtimeNoSchema = { supported: false };

function ackFor(
  line: PreOrderCheckoutLineInput,
  overrides: Partial<PreOrderAckInput> = {},
): PreOrderAckInput {
  const info = line.info!;
  return {
    productId: line.productId,
    variantId: line.variantId,
    acknowledged: true,
    ackText: buildPreOrderAckText(info.minDeliveryDays!, info.maxDeliveryDays!),
    ...overrides,
  };
}

describe("server-side pre-order acknowledgement gate", () => {
  it("passes in-stock-only orders untouched, with no pre-order payload", () => {
    const result = validatePreOrderCheckout([inStockLine], [], runtimeNoSchema);
    expect(result.ok).toBe(true);
    expect(result.payload).toBeUndefined();
  });

  it("requires a matching acknowledgement for every pre-order line in a mixed cart", () => {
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

  it("rejects acknowledgement text that is too short", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine],
      [ackFor(preOrderLine, { ackText: "ok" })],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("ack_required");
  });

  it("rejects forged text even when it has an acceptable length", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine],
      [ackFor(preOrderLine, { ackText: "I accept whatever terms the customer invented" })],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("ack_required");
  });

  it("rejects whitespace-padded or truncated canonical acknowledgement text", () => {
    const canonical = buildPreOrderAckText(14, 25);
    for (const ackText of [` ${canonical}`, `${canonical} `, canonical.slice(0, -1), `${canonical}x`]) {
      const result = validatePreOrderCheckout(
        [preOrderLine],
        [ackFor(preOrderLine, { ackText })],
        runtimeWithSchema,
      );
      expect(result.ok).toBe(false);
      expect(result.code).toBe("ack_required");
    }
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

  it("accepts the exact displayed acknowledgement and emits server-owned snapshots", () => {
    const result = validatePreOrderCheckout(
      [preOrderLine, inStockLine],
      [ackFor(preOrderLine)],
      runtimeWithSchema,
    );
    expect(result.ok).toBe(true);
    expect(result.payload?.acknowledgements).toHaveLength(1);
    const entry = result.payload!.acknowledgements[0]!;
    expect(entry).toMatchObject({
      product_id: preOrderLine.productId,
      variant_id: null,
      acknowledged: true,
      minDeliveryDays: 14,
      maxDeliveryDays: 25,
    });
    expect(entry.ackText).toBe(buildPreOrderAckText(14, 25));
  });

  it("uses a custom saved estimate in both acknowledgement and payload", () => {
    const customLine: PreOrderCheckoutLineInput = {
      ...preOrderLine,
      info: { ...baseInfo, minDeliveryDays: 7, maxDeliveryDays: 10 },
    };
    const result = validatePreOrderCheckout([customLine], [ackFor(customLine)], runtimeWithSchema);
    expect(result.ok).toBe(true);
    expect(result.payload?.acknowledgements[0]).toMatchObject({
      minDeliveryDays: 7,
      maxDeliveryDays: 10,
      ackText: buildPreOrderAckText(7, 10),
    });
  });

  it("fails closed when the database schema is not available", () => {
    const result = validatePreOrderCheckout([preOrderLine], [ackFor(preOrderLine)], runtimeNoSchema);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("schema_unavailable");
  });

  it("fails closed when the Admin schema is not verified", () => {
    const result = validatePreOrderCheckout([preOrderLine], [ackFor(preOrderLine)], {
      supported: false,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("schema_unavailable");
  });

  it("fails closed for disabled or invalid estimate configuration", () => {
    for (const info of [
      { ...baseInfo, preorderEnabled: false },
      { ...baseInfo, minDeliveryDays: 30, maxDeliveryDays: 10 },
      { ...baseInfo, minDeliveryDays: null, maxDeliveryDays: null },
    ]) {
      const result = validatePreOrderCheckout(
        [{ ...preOrderLine, info }],
        [ackFor(preOrderLine)],
        runtimeWithSchema,
      );
      expect(result.ok).toBe(false);
      expect(result.code).toBe("pre_order_unavailable");
    }
  });
});

import { describe, expect, it, vi, beforeEach } from "vitest";

const serverMock = vi.hoisted(() => ({
  probeResponse: { data: [], error: null } as { data: unknown; error: unknown },
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    from: () => ({
      select: () => ({
        limit: () => Promise.resolve(serverMock.probeResponse),
      }),
    }),
  }),
  isSupabaseConfigured: () => true,
  getSupabaseAdminClient: () => null,
  verifyAuthenticatedUser: async () => null,
}));

import {
  markPreOrderItemsConfirmed,
  markPreOrderItemsConfirmedByReference,
  __resetPreOrderSupportForTests,
} from "@/lib/preorder-support";

function makeAdmin(rows: Array<Record<string, unknown>>) {
  const updates: Array<{ id: string; values: Record<string, unknown> }> = [];
  const selects: string[][] = [];
  const admin = {
    from(table: string) {
      if (table !== "order_items") throw new Error(`unexpected table ${table}`);
      return {
        select(columns: string) {
          selects.push(columns.split(","));
          return {
            eq: () => ({
              eq: () => ({
                eq: () => Promise.resolve({ data: rows, error: null }),
              }),
            }),
          };
        },
        update(values: Record<string, unknown>) {
          return {
            eq: (_col: string, id: string) => ({
              eq: () => {
                updates.push({ id: String(id), values });
                return Promise.resolve({ error: null });
              },
            }),
          };
        },
      };
    },
  };
  return { admin, updates, selects };
}

beforeEach(() => {
  __resetPreOrderSupportForTests();
  serverMock.probeResponse = { data: [], error: null };
});

describe("post-verified-payment pre-order transition (Part 2.5)", () => {
  it("advances pending PRE_ORDER items to pre_order_confirmed with history", async () => {
    const { admin, updates } = makeAdmin([
      { id: "item-1", fulfilment_history: [{ status: "pending", at: "2026-12-12T10:00:00Z" }] },
    ]);
    await markPreOrderItemsConfirmed(admin as never, "order-1");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.values.fulfilment_status).toBe("pre_order_confirmed");
    const history = updates[0]!.values.fulfilment_history as Array<{ status: string }>;
    expect(history).toHaveLength(2);
    expect(history[1]!.status).toBe("pre_order_confirmed");
  });

  it("is a no-op on the legacy schema (fail closed, never breaks payment confirmation)", async () => {
    serverMock.probeResponse = {
      data: null,
      error: { message: 'column "fulfilment_type" does not exist', code: "42703" },
    };
    const { admin, updates, selects } = makeAdmin([{ id: "item-1", fulfilment_history: [] }]);
    await markPreOrderItemsConfirmed(admin as never, "order-1");
    expect(selects).toHaveLength(0);
    expect(updates).toHaveLength(0);
  });

  it("only touches rows still at pending (idempotent)", async () => {
    // The query itself filters fulfilment_status='pending': an empty result
    // means everything already transitioned - nothing is written again.
    const { admin, updates } = makeAdmin([]);
    await markPreOrderItemsConfirmed(admin as never, "order-1");
    expect(updates).toHaveLength(0);
  });

  it("resolves the order from the Paystack reference before transitioning", async () => {
    const { admin, updates } = makeAdmin([{ id: "item-1", fulfilment_history: [] }]);
    const base = admin as unknown as {
      from: (table: string) => unknown;
    };
    const originalFrom = base.from.bind(base);
    const scoped = {
      from(table: string) {
        if (table === "orders") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: { id: "order-77" }, error: null }),
              }),
            }),
          };
        }
        return originalFrom(table);
      },
    };
    await markPreOrderItemsConfirmedByReference(scoped as never, "pay_ref_1");
    expect(updates).toHaveLength(1);
  });

  it("writes nothing when the reference resolves to no order", async () => {
    const { admin, updates } = makeAdmin([]);
    const base = admin as unknown as { from: (table: string) => unknown };
    const originalFrom = base.from.bind(base);
    const scoped = {
      from(table: string) {
        if (table === "orders") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: null, error: null }),
              }),
            }),
          };
        }
        return originalFrom(table);
      },
    };
    await markPreOrderItemsConfirmedByReference(scoped as never, "pay_ref_missing");
    expect(updates).toHaveLength(0);
  });
});

/**
 * Server-side pre-order support probe. Reads only the adapter contract columns
 * (names live in preorder-contract.ts) and fails closed: while the shared DB
 * has no pre-order schema, the storefront keeps today's in-stock behaviour and
 * logs a once-per-table diagnostic instead of pretending pre-order exists.
 */
import { PRE_ORDER_PROBE_COLUMN, PRE_ORDER_PRODUCT_COLUMNS } from "@/lib/preorder-contract";

type ProbeResult = boolean | null;
let probeResult: ProbeResult = null;
let globalEnabledResult: boolean | null = null;
const diagnosed = new Set<string>();

function diagnoseOnce(table: string, error: { message?: string; code?: string }) {
  if (diagnosed.has(table)) return;
  diagnosed.add(table);
  console.warn(
    `[pre-order] ${table} pre-order contract not available (${error.code ?? "unknown"}: ${
      error.message ?? "no detail"
    }); storefront continues with in-stock behaviour`,
  );
}

/** True only when products carries the pre-order contract columns. */
export async function detectPreOrderSupport(): Promise<boolean> {
  if (probeResult !== null) return probeResult;
  try {
    const { getSupabaseServerClient, isSupabaseConfigured } = await import("@/lib/supabase/server");
    const supabase = getSupabaseServerClient();
    if (!supabase || !isSupabaseConfigured()) {
      probeResult = false;
      return probeResult;
    }
    const { error } = await (supabase
      .from("products")
      .select(PRE_ORDER_PROBE_COLUMN)
      .limit(1) as unknown as PromiseLike<{
      data: unknown;
      error: { message?: string; code?: string } | null;
    }>);
    if (error) {
      diagnoseOnce("products", error);
      probeResult = false;
      return probeResult;
    }
    probeResult = true;
  } catch (error) {
    diagnoseOnce("products", {
      message: error instanceof Error ? error.message : "probe threw",
    });
    probeResult = false;
  }
  return probeResult;
}

/** Global Admin kill switch (store_settings.pre_order_enabled). Default false. */
export async function getGlobalPreOrderEnabled(): Promise<boolean> {
  if (globalEnabledResult !== null) return globalEnabledResult;
  try {
    const { getSupabaseServerClient, isSupabaseConfigured } = await import("@/lib/supabase/server");
    const supabase = getSupabaseServerClient();
    if (!supabase || !isSupabaseConfigured()) {
      globalEnabledResult = false;
      return globalEnabledResult;
    }
    const { data, error } = await (supabase
      .from("store_settings")
      .select("pre_order_enabled")
      .eq("id", "default")
      .maybeSingle() as unknown as PromiseLike<{
      data: { pre_order_enabled?: boolean } | null;
      error: { message?: string; code?: string } | null;
    }>);
    if (error) {
      diagnoseOnce("store_settings", error);
      globalEnabledResult = false;
      return globalEnabledResult;
    }
    globalEnabledResult = data?.pre_order_enabled === true;
  } catch (error) {
    diagnoseOnce("store_settings", {
      message: error instanceof Error ? error.message : "probe threw",
    });
    globalEnabledResult = false;
  }
  return globalEnabledResult;
}

/** Server-side snapshot of pre-order support for API routes / pages. */
export async function getPreOrderRuntime(): Promise<{ supported: boolean; globalEnabled: boolean }> {
  const supported = await detectPreOrderSupport();
  if (!supported) return { supported: false, globalEnabled: false };
  return { supported: true, globalEnabled: await getGlobalPreOrderEnabled() };
}

/** Test hook — clears the process-lifetime cache. */
export function __resetPreOrderSupportForTests(): void {
  probeResult = null;
  globalEnabledResult = null;
  diagnosed.clear();
}

/** Column list for catalogue selects that should carry fulfilment data. */
export function preOrderSelectColumns(): string {
  return PRE_ORDER_PRODUCT_COLUMNS;
}

/**
 * After a VERIFIED payment (only the trusted finalize paths call this), advance
 * the order's PRE_ORDER items from 'pending' to 'pre_order_confirmed'
 * ("Pre-Order Confirmed - Waiting for Supplier Order"). Idempotent: only rows
 * still at 'pending' move, and only with a server-built history entry. No-op on
 * the legacy schema; never throws into payment confirmation.
 */
export async function markPreOrderItemsConfirmed(
  admin: { from: (table: string) => never } | unknown,
  orderId: string,
): Promise<void> {
  if (!orderId) return;
  if (!(await detectPreOrderSupport())) return;
  const client = admin as {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (
          column: string,
          value: string,
        ) => {
          eq: (
            column: string,
            value: string,
          ) => {
            eq: (
              column: string,
              value: string,
            ) => PromiseLike<{
              data: unknown;
              error: unknown;
            }>;
          };
        };
      };
      update: (values: Record<string, unknown>) => {
        eq: (
          column: string,
          value: string,
        ) => {
          eq: (column: string, value: string) => PromiseLike<{ error: unknown }>;
        };
      };
    };
  };
  try {
    const { data: rows, error } = await client
      .from("order_items")
      .select("id,fulfilment_history")
      .eq("order_id", orderId)
      .eq("fulfilment_type", "PRE_ORDER")
      .eq("fulfilment_status", "pending");
    if (error || !Array.isArray(rows)) return;
    const at = new Date().toISOString();
    for (const row of rows as Array<{ id: string; fulfilment_history: unknown }>) {
      const history = Array.isArray(row.fulfilment_history) ? row.fulfilment_history : [];
      await client
        .from("order_items")
        .update({
          fulfilment_status: "pre_order_confirmed",
          fulfilment_history: [...history, { status: "pre_order_confirmed", at }],
        })
        .eq("id", String(row.id))
        .eq("fulfilment_status", "pending");
    }
  } catch (error) {
    console.warn(
      `[pre-order] could not advance items for order ${orderId}: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
  }
}

/**
 * Same transition, resolved by Paystack payment reference. This is what the
 * trusted payment paths (server verify, Paystack webhook, POD balance settle)
 * call right after finalize_paid_paystack_order succeeds.
 */
export async function markPreOrderItemsConfirmedByReference(
  admin: unknown,
  paymentReference: string,
): Promise<void> {
  if (!paymentReference || !(await detectPreOrderSupport())) return;
  const client = admin as {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (
          column: string,
          value: string,
        ) => {
          maybeSingle: () => PromiseLike<{
            data: { id?: string } | null;
            error: unknown;
          }>;
        };
      };
    };
  };
  try {
    const { data: orderRow } = await client
      .from("orders")
      .select("id")
      .eq("payment_reference", paymentReference)
      .maybeSingle();
    const orderId = orderRow?.id;
    if (typeof orderId === "string" && orderId) {
      await markPreOrderItemsConfirmed(admin, orderId);
    }
  } catch (error) {
    console.warn(
      `[pre-order] could not resolve order for reference: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
  }
}

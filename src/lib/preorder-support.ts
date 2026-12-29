/**
 * Server-side pre-order support probe. Reads only the adapter contract columns
 * (names live in preorder-contract.ts) and fails closed: while the shared DB
 * has no pre-order schema, the storefront keeps today's in-stock behaviour and
 * logs a once-per-table diagnostic instead of pretending pre-order exists.
 */
import {
  PRE_ORDER_PROBE_COLUMN,
  PRE_ORDER_PRODUCT_COLUMNS,
  type PreorderRuntime,
} from "@/lib/preorder-contract";

type ProbeResult = boolean | null;
let probeResult: ProbeResult = null;
let probeSchemaUnknown = false;
let probeTypeOnly = false;
const diagnosed = new Set<string>();

function diagnoseOnce(table: string, error: { message?: string; code?: string }) {
  if (diagnosed.has(table)) return;
  diagnosed.add(table);
  console.warn(
    `[pre-order] ${table} pre-order contract not available (${error.code ?? "unknown"}: ${
      error.message ?? "no detail"
    }); unknown schemas fail closed`,
  );
}

function isMissingColumn(error: { message?: string; code?: string }, column: string): boolean {
  const message = error.message?.toLowerCase() ?? "";
  const namesColumn = message.includes(column.toLowerCase());
  if (!namesColumn) return false;
  // PostgreSQL reports 42703. PostgREST can instead hide the same missing
  // column behind PGRST204 and a schema-cache "could not find" message.
  if (error.code === "42703") {
    return message.includes("does not exist") || message.includes("undefined");
  }
  if (error.code === "PGRST204") {
    return message.includes("could not find") || message.includes("not found") || message.includes("schema cache");
  }
  return message.includes("schema cache") &&
    (message.includes("could not find") || message.includes("not found"));
}

function probeContainsColumns(data: unknown, columns: string[]): boolean {
  if (!Array.isArray(data)) return false;
  // An empty result still proves that PostgREST accepted every selected column.
  if (data.length === 0) return true;
  return data.every(
    (row) =>
      typeof row === "object" &&
      row !== null &&
      columns.every((column) => Object.prototype.hasOwnProperty.call(row, column)),
  );
}

function incompleteProbeResponse(): { message: string; code: string } {
  return { message: "probe returned an incomplete product row", code: "invalid_probe_response" };
}

/**
 * Probe the type first, then every normalized configuration column. This
 * distinguishes an untouched legacy schema from a partial adapter schema and
 * from an unknown permission/network failure.
 */
export async function detectPreOrderSupport(options?: { fresh?: boolean }): Promise<boolean> {
  // Catalogue reads may reuse the process-lifetime probe. Checkout and payment
  // paths opt into a fresh probe so a schema deployed after server startup cannot
  // be mistaken for the legacy in-stock schema.
  if (!options?.fresh && probeResult !== null) return probeResult;
  try {
    const { getSupabaseServerClient, isSupabaseConfigured } = await import("@/lib/supabase/server");
    const supabase = getSupabaseServerClient();
    if (!supabase || !isSupabaseConfigured()) {
      // Missing public configuration is not proof of a legacy schema. Catalogue
      // callers handle their own not-configured state; authoritative order/payment
      // gates must fail closed instead of assuming every product is in-stock.
      probeSchemaUnknown = true;
      probeTypeOnly = false;
      probeResult = false;
      return probeResult;
    }
    const typeProbe = await (supabase
      .from("products")
      .select(PRE_ORDER_PROBE_COLUMN)
      .limit(1) as unknown as PromiseLike<{
      data: unknown;
      error: { message?: string; code?: string } | null;
    }>);
    if (typeProbe.error) {
      diagnoseOnce("products", typeProbe.error);
      probeSchemaUnknown = !isMissingColumn(typeProbe.error, PRE_ORDER_PROBE_COLUMN);
      probeTypeOnly = false;
      probeResult = false;
      return probeResult;
    }
    if (!probeContainsColumns(typeProbe.data, [PRE_ORDER_PROBE_COLUMN])) {
      diagnoseOnce("products", incompleteProbeResponse());
      probeSchemaUnknown = true;
      probeTypeOnly = false;
      probeResult = false;
      return probeResult;
    }

    const contractProbe = await (supabase
      .from("products")
      .select(PRE_ORDER_PRODUCT_COLUMNS)
      .limit(1) as unknown as PromiseLike<{
      data: unknown;
      error: { message?: string; code?: string } | null;
    }>);
    if (contractProbe.error) {
      diagnoseOnce("products", contractProbe.error);
      const missingConfig = PRE_ORDER_PRODUCT_COLUMNS.split(",").some((column) =>
        isMissingColumn(contractProbe.error!, column.trim()),
      );
      const typeDisappeared = isMissingColumn(contractProbe.error, PRE_ORDER_PROBE_COLUMN);
      probeSchemaUnknown = !missingConfig || typeDisappeared;
      // The type was known to exist. Keep it in catalogue selects so old or
      // disabled pre-order rows are hidden instead of becoming in-stock.
      probeTypeOnly = missingConfig && !probeSchemaUnknown;
      probeResult = false;
      return probeResult;
    }
    if (!probeContainsColumns(contractProbe.data, PRE_ORDER_PRODUCT_COLUMNS.split(",").map((column) => column.trim()))) {
      diagnoseOnce("products", incompleteProbeResponse());
      probeSchemaUnknown = true;
      probeTypeOnly = false;
      probeResult = false;
      return probeResult;
    }
    probeSchemaUnknown = false;
    probeTypeOnly = false;
    probeResult = true;
  } catch (error) {
    diagnoseOnce("products", {
      message: error instanceof Error ? error.message : "probe threw",
    });
    probeSchemaUnknown = true;
    probeTypeOnly = false;
    probeResult = false;
  }
  return probeResult;
}

/**
 * Server-side snapshot of pre-order support for API routes / pages.
 *
 * Admin has no verified global pre-order purchase switch. The per-product
 * `preorder_enabled` value is therefore the only enablement gate; do not add a
 * read of an invented `store_settings.preorder_enabled` column here.
 */
export async function getPreOrderRuntime(options?: {
  /** Bypass the process-lifetime cache for authoritative order/payment gates. */
  fresh?: boolean;
}): Promise<PreorderRuntime> {
  const supported = await detectPreOrderSupport(options);
  if (!supported) {
    if (probeSchemaUnknown) return { supported: false, schemaUnknown: true };
    if (probeTypeOnly) return { supported: false, typeOnly: true };
    return { supported: false };
  }
  return { supported: true };
}

/** Test hook — clears the process-lifetime cache. */
export function __resetPreOrderSupportForTests(): void {
  probeResult = null;
  probeSchemaUnknown = false;
  probeTypeOnly = false;
  diagnosed.clear();
}

/** Column list for catalogue selects that should carry fulfilment data. */
export function preOrderSelectColumns(): string {
  return PRE_ORDER_PRODUCT_COLUMNS;
}

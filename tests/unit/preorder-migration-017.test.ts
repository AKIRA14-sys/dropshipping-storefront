import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const sql = readFileSync(
  path.join(root, "supabase/migrations/017_preorder_storefront_admin_adapter.sql"),
  "utf8",
);

function requiredIndex(marker: string, from = 0): number {
  const index = sql.indexOf(marker, from);
  if (index < 0) throw new Error(`Missing migration marker: ${marker}`);
  return index;
}

function section(startMarker: string, endMarker: string, from = 0): string {
  const start = requiredIndex(startMarker, from);
  const end = requiredIndex(endMarker, start);
  return sql.slice(start, end + endMarker.length);
}

// These are static, location-aware checks. They do not execute SQL or claim that
// the migration has been applied to a database.
const preflightStart = requiredIndex("do $$");
const preflightEnd = requiredIndex("\nend $$;", preflightStart);
const preflight = sql.slice(preflightStart, preflightEnd + "\nend $$;".length);
const firstFunction = requiredIndex("create or replace function");
const obsoleteError = requiredIndex("Obsolete migration 014 objects are present", preflightStart);
const obsoleteGuardEnd = requiredIndex("end if;", obsoleteError);

const checkoutSixStart = requiredIndex(
  "create or replace function public.create_checkout_order(",
  firstFunction,
);
const checkoutSixEnd = requiredIndex("\nend $$;", checkoutSixStart);
const checkoutSix = sql.slice(checkoutSixStart, checkoutSixEnd + "\nend $$;".length);
const checkoutFiveStart = requiredIndex(
  "create or replace function public.create_checkout_order(",
  checkoutSixEnd,
);
const checkoutFiveEnd = requiredIndex("\n$$;", checkoutFiveStart);
const checkoutFive = sql.slice(checkoutFiveStart, checkoutFiveEnd + "\n$$;".length);
const finalizerStart = requiredIndex(
  "create or replace function public.finalize_paid_paystack_order(",
  checkoutFiveEnd,
);
const finalizerEnd = requiredIndex("\n$$;", finalizerStart);
const finalizer = sql.slice(finalizerStart, finalizerEnd + "\n$$;".length);
const ledgerStart = requiredIndex(
  "create or replace function public.record_verified_paystack_payment(",
  finalizerEnd,
);
const ledgerEnd = requiredIndex("\n$$;", ledgerStart);
const ledger = sql.slice(ledgerStart, ledgerEnd + "\n$$;".length);
const safeReadStart = requiredIndex(
  "create or replace function public.get_storefront_order_fulfilment(",
  ledgerEnd,
);
const safeRead = section(
  "create or replace function public.get_storefront_order_fulfilment(",
  "\n$$;",
  ledgerEnd,
);

const safeguards = [
  {
    signature: "public.create_checkout_order(uuid,text,jsonb,jsonb,uuid)",
    condition: "is null then",
    message: "Expected five-argument checkout function is missing. Review before applying 017.",
  },
  {
    signature: "public.finalize_paid_paystack_order(text,bigint,text)",
    condition: "is null then",
    message: "Expected Paystack finalizer is missing. Review before applying 017.",
  },
  {
    signature: "public.record_verified_paystack_payment(text,uuid,bigint,text)",
    condition: "is not null then",
    message: "Payment ledger RPC already exists. Review its implementation before applying 017.",
  },
] as const;

function safeguardPositions(): number[] {
  return safeguards.map(({ signature }) => requiredIndex(`'${signature}'`, obsoleteGuardEnd));
}

describe("migration 017 payment compatibility preflight", () => {
  it("places all three safeguards after the obsolete 014 guard inside the initial DO block", () => {
    let previous = obsoleteGuardEnd;
    for (const safeguard of safeguards) {
      const signaturePosition = requiredIndex(`'${safeguard.signature}'`, previous);
      expect(signaturePosition).toBeLessThan(preflightEnd);
      const ifPosition = sql.lastIndexOf("if to_regprocedure(", signaturePosition);
      expect(ifPosition).toBeGreaterThan(previous);
      const endPosition = requiredIndex("end if;", signaturePosition);
      expect(endPosition).toBeLessThan(preflightEnd);
      const guard = sql.slice(ifPosition, endPosition);
      expect(guard).toContain(`'${safeguard.signature}'`);
      expect(guard).toContain(safeguard.condition);
      expect(guard).toContain(safeguard.message);
      previous = endPosition;
    }
  });

  it("runs every safeguard before any CREATE OR REPLACE FUNCTION statement", () => {
    expect(preflightStart).toBeLessThan(firstFunction);
    expect(preflightEnd).toBeLessThan(firstFunction);
    const positions = safeguardPositions();
    expect(positions).toHaveLength(3);
    expect(positions[0]).toBeGreaterThan(obsoleteGuardEnd);
    expect(positions[0]).toBeLessThan(positions[1]);
    expect(positions[1]).toBeLessThan(positions[2]);
    for (const position of positions) {
      expect(position).toBeGreaterThan(preflightStart);
      expect(position).toBeLessThan(preflightEnd);
      expect(position).toBeLessThan(firstFunction);
    }
    expect(sql.slice(preflightEnd, firstFunction)).not.toContain(
      "create or replace function",
    );
  });

  it("creates the ledger RPC later and keeps its execution service-role-only", () => {
    expect(ledgerStart).toBeGreaterThan(preflightEnd);
    expect(ledgerStart).toBeGreaterThan(finalizerStart);
    expect(ledger).toContain("from public.nextvo_verified_payments");
    expect(ledger).toContain("pg_advisory_xact_lock");
    const privileges = sql.slice(ledgerEnd, safeReadStart);
    expect(privileges).toContain(
      "revoke all on function public.record_verified_paystack_payment(text, uuid, bigint, text)\n  from public, anon, authenticated;",
    );
    expect(privileges).toContain(
      "grant execute on function public.record_verified_paystack_payment(text, uuid, bigint, text)\n  to service_role;",
    );
    expect(privileges).not.toMatch(
      /grant\s+execute[\s\S]*?to\s+(?:anon|authenticated|public)\s*;/i,
    );
  });

  it("retains both checkout signatures and the five-argument wrapper", () => {
    const definitions = [
      ...sql.matchAll(
        /create or replace function public\.create_checkout_order\(([\s\S]*?)\)\s*returns jsonb/g,
      ),
    ];
    expect(definitions).toHaveLength(2);
    expect(definitions[0]?.[1]).toContain("p_pre_order jsonb");
    expect(definitions[1]?.[1]).toContain("p_profile_id uuid default null");
    expect(checkoutFive).toContain(
      "return public.create_checkout_order(p_user_id, p_customer_email, p_delivery, p_items, p_profile_id, '{}'::jsonb);",
    );
    expect(sql.slice(checkoutSixEnd, checkoutFiveStart)).toContain(
      "grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid, jsonb)",
    );
    expect(sql.slice(checkoutFiveEnd, finalizerStart)).toContain(
      "grant execute on function public.create_checkout_order(uuid, text, jsonb, jsonb, uuid)",
    );
  });

  it("preserves the Admin fulfilment preflight, capture, event, and snapshot integration", () => {
    for (const required of [
      "public.nextvo_order_item_fulfilment",
      "public.nextvo_order_fulfilment_events",
      "public.nextvo_verified_payments",
      "public.nextvo_capture_preorder_fulfilment()",
      "nextvo_capture_preorder_fulfilment_trg",
      "nextvo_mark_preorder_confirmed_trg",
      "nextvo_order_item_fulfilment_status_required",
    ]) {
      expect(preflight).toContain(required);
    }
    expect(preflightEnd).toBeLessThan(checkoutSixStart);
    expect(checkoutSix).toContain("left join public.nextvo_order_item_fulfilment f");
    expect(checkoutSix).toContain("Pre-Order fulfilment snapshot could not be captured");
    expect(checkoutSix).toContain("customer_preorder_acknowledged");
    expect(finalizer).toContain("from public.nextvo_order_item_fulfilment f");
  });

  it("keeps supplier economics and raw administration data out of the customer projection", () => {
    expect(safeRead).toContain("o.user_id = auth.uid()");
    expect(safeRead).toContain("f.supplier_tracking_number");
    expect(safeRead).toContain("f.speedaf_tracking_url");
    for (const forbidden of [
      "supplier_cost_ngn",
      "estimated_profit_ngn",
      "supplier_tracking_url",
      "e.detail",
      "actor_id",
    ]) {
      expect(safeRead).not.toContain(forbidden);
    }
  });

  it("skips physical stock decrement only for captured pre-order lines", () => {
    const decrementComment = requiredIndex("-- Decrement stock", finalizerStart);
    const loopStart = requiredIndex("if not v_is_balance_payment then", decrementComment);
    const loopEnd = requiredIndex("end loop;", loopStart);
    const loop = finalizer.slice(loopStart - finalizerStart, loopEnd - finalizerStart);
    const snapshotCheck = loop.indexOf("from public.nextvo_order_item_fulfilment f");
    const preOrderIf = loop.indexOf("if v_item.is_preorder then");
    const continueStatement = loop.indexOf("continue;", preOrderIf);
    const variantUpdate = loop.indexOf("update public.product_variants pv");
    const productUpdate = loop.indexOf("update public.products p");
    expect(snapshotCheck).toBeGreaterThan(-1);
    expect(loop).toContain("f.fulfilment_type = 'pre_order'");
    expect(preOrderIf).toBeGreaterThan(snapshotCheck);
    expect(continueStatement).toBeGreaterThan(preOrderIf);
    expect(continueStatement).toBeLessThan(variantUpdate);
    expect(continueStatement).toBeLessThan(productUpdate);
    expect(loop.match(/continue;/g)).toHaveLength(1);
  });

  it("retains regular variant and product stock decrement paths", () => {
    const decrementComment = requiredIndex("-- Decrement stock", finalizerStart);
    const loopStart = requiredIndex("if not v_is_balance_payment then", decrementComment);
    const loopEnd = requiredIndex("end loop;", loopStart);
    const loop = finalizer.slice(loopStart - finalizerStart, loopEnd - finalizerStart);
    const variantBranch = loop.indexOf("if v_item.variant_id is not null then");
    const productBranch = loop.indexOf("elsif v_item.product_id is not null then");
    expect(variantBranch).toBeGreaterThan(-1);
    expect(productBranch).toBeGreaterThan(variantBranch);
    expect(loop).toContain(
      "set stock_quantity = greatest(pv.stock_quantity - v_item.quantity, 0)",
    );
    expect(loop).toContain("set stock_quantity = greatest(p.stock_quantity - v_item.quantity, 0)");
    expect(loop).toContain("v_shortfall := true;");
  });
});

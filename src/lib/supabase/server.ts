import "server-only";
import { cache } from "react";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { ShippingZone } from "@/types/shipping";

function supabaseUrl(): string | undefined {
  const value = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.hostname === "localhost" ? value : undefined;
  } catch {
    return undefined;
  }
}

function supabaseServiceRoleKey(): string | undefined {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return key || undefined;
}

export function isSupabaseAdminConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseServiceRoleKey());
}

// Public catalog reads only. Customer data stays behind browser sessions and RLS.
export function getSupabaseServerClient() {
  return getSupabaseClient();
}

// Privileged server-only client used strictly inside verified API routes and webhooks.
export function getSupabaseAdminClient(): SupabaseClient | null {
  const url = supabaseUrl();
  const serviceKey = supabaseServiceRoleKey();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export async function verifyAuthenticatedUser(request: Request): Promise<User | null> {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const accessToken = match?.[1]?.trim();
  if (!accessToken) return null;
  const supabase = getSupabaseServerClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser(accessToken);
  if (error || !data?.user) return null;
  return data.user;
}

export const getActiveShippingZones = cache(async (): Promise<ShippingZone[]> => {
  const supabase = getSupabaseServerClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("shipping_zones")
    .select(
      "id,slug,name,country_code,states,is_fallback,fee_ngn,free_shipping_threshold_ngn,estimated_days_min,estimated_days_max,delivery_note,display_order",
    )
    .eq("active", true)
    .order("display_order", { ascending: true });
  if (error || !data) return [];
  return data.map((row) => ({
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    country_code: String(row.country_code || "NG").toUpperCase(),
    states: Array.isArray(row.states)
      ? row.states.filter((item): item is string => typeof item === "string")
      : [],
    is_fallback: row.is_fallback === true,
    fee_ngn: Number(row.fee_ngn ?? 0),
    free_shipping_threshold_ngn:
      row.free_shipping_threshold_ngn === null || row.free_shipping_threshold_ngn === undefined
        ? null
        : Number(row.free_shipping_threshold_ngn),
    estimated_days_min:
      row.estimated_days_min === null || row.estimated_days_min === undefined
        ? null
        : Number(row.estimated_days_min),
    estimated_days_max:
      row.estimated_days_max === null || row.estimated_days_max === undefined
        ? null
        : Number(row.estimated_days_max),
    delivery_note: typeof row.delivery_note === "string" ? row.delivery_note : "",
    display_order: Number(row.display_order ?? 0),
  }));
});

export { isSupabaseConfigured };

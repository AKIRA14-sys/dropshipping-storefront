import "server-only";
import { DEFAULT_PROMO_RUNTIME, DEFAULT_STORE_REVIEWS, DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import { getSupabaseAdminClient, getSupabaseServerClient } from "@/lib/supabase/server";
import type { PodCoverage, PromoRuntimeState, StoreReview, StoreSettings } from "@/types/store-settings";

function readClient() {
  return getSupabaseAdminClient() ?? getSupabaseServerClient();
}

export async function getStoreSettings(): Promise<StoreSettings> {
  const client = readClient();
  if (!client) return DEFAULT_STORE_SETTINGS;

  try {
    const { data, error } = await client.from("store_settings").select("*").eq("id", "default").maybeSingle();
    if (error || !data) return DEFAULT_STORE_SETTINGS;

    const row = data as Record<string, unknown>;
    const podCoverage: PodCoverage = row.pod_coverage === "nationwide" ? "nationwide" : "ibadan_only";

    return {
      ownerName:
        typeof row.owner_name === "string" && row.owner_name.trim() ? row.owner_name.trim() : "Akira",
      storeLocation:
        typeof row.store_location === "string" && row.store_location.trim()
          ? row.store_location.trim()
          : DEFAULT_STORE_SETTINGS.storeLocation,
      whatsappNumber:
        typeof row.whatsapp_number === "string" && row.whatsapp_number.trim()
          ? row.whatsapp_number.trim()
          : DEFAULT_STORE_SETTINGS.whatsappNumber,
      workingHours:
        typeof row.working_hours === "string" && row.working_hours.trim()
          ? row.working_hours.trim()
          : DEFAULT_STORE_SETTINGS.workingHours,
      podEnabled: typeof row.pod_enabled === "boolean" ? row.pod_enabled : DEFAULT_STORE_SETTINGS.podEnabled,
      podCoverage,
      commitmentFeeIbadanNgn:
        row.commitment_fee_ibadan_ngn !== undefined && row.commitment_fee_ibadan_ngn !== null
          ? Number(row.commitment_fee_ibadan_ngn)
          : DEFAULT_STORE_SETTINGS.commitmentFeeIbadanNgn,
      commitmentFeeOutsideNgn:
        row.commitment_fee_outside_ngn !== undefined && row.commitment_fee_outside_ngn !== null
          ? Number(row.commitment_fee_outside_ngn)
          : DEFAULT_STORE_SETTINGS.commitmentFeeOutsideNgn,
      ibadanDeliveryFeeNgn:
        row.ibadan_delivery_fee_ngn !== undefined && row.ibadan_delivery_fee_ngn !== null
          ? Number(row.ibadan_delivery_fee_ngn)
          : DEFAULT_STORE_SETTINGS.ibadanDeliveryFeeNgn,
      ibadanCutoffHour:
        typeof row.ibadan_cutoff_hour === "number"
          ? row.ibadan_cutoff_hour
          : DEFAULT_STORE_SETTINGS.ibadanCutoffHour,
      ibadanSameDayNote:
        typeof row.ibadan_same_day_note === "string" && row.ibadan_same_day_note.trim()
          ? row.ibadan_same_day_note.trim()
          : DEFAULT_STORE_SETTINGS.ibadanSameDayNote,
      outsideIbadanDeliveryNote:
        typeof row.outside_ibadan_delivery_note === "string" && row.outside_ibadan_delivery_note.trim()
          ? row.outside_ibadan_delivery_note.trim()
          : DEFAULT_STORE_SETTINGS.outsideIbadanDeliveryNote,
      returnWindowDaysMin:
        typeof row.return_window_days_min === "number"
          ? row.return_window_days_min
          : DEFAULT_STORE_SETTINGS.returnWindowDaysMin,
      returnWindowDaysMax:
        typeof row.return_window_days_max === "number"
          ? row.return_window_days_max
          : DEFAULT_STORE_SETTINGS.returnWindowDaysMax,
      returnPolicySummary:
        typeof row.return_policy_summary === "string" && row.return_policy_summary.trim()
          ? row.return_policy_summary.trim()
          : DEFAULT_STORE_SETTINGS.returnPolicySummary,
      firstOrdersPromoEnabled:
        typeof row.first_orders_promo_enabled === "boolean"
          ? row.first_orders_promo_enabled
          : DEFAULT_STORE_SETTINGS.firstOrdersPromoEnabled,
      firstOrdersPromoLimit:
        typeof row.first_orders_promo_limit === "number"
          ? row.first_orders_promo_limit
          : DEFAULT_STORE_SETTINGS.firstOrdersPromoLimit,
      firstOrdersFreeIbadanDelivery:
        typeof row.first_orders_free_ibadan_delivery === "boolean"
          ? row.first_orders_free_ibadan_delivery
          : DEFAULT_STORE_SETTINGS.firstOrdersFreeIbadanDelivery,
      firstOrdersGiftLabel:
        typeof row.first_orders_gift_label === "string"
          ? row.first_orders_gift_label.trim()
          : DEFAULT_STORE_SETTINGS.firstOrdersGiftLabel,
      preDispatchVideoEnabled:
        typeof row.pre_dispatch_video_enabled === "boolean"
          ? row.pre_dispatch_video_enabled
          : DEFAULT_STORE_SETTINGS.preDispatchVideoEnabled,
      inspectBeforeBalanceEnabled:
        typeof row.inspect_before_balance_enabled === "boolean"
          ? row.inspect_before_balance_enabled
          : DEFAULT_STORE_SETTINGS.inspectBeforeBalanceEnabled,
      aiAssistantEnabled:
        typeof row.ai_assistant_enabled === "boolean"
          ? row.ai_assistant_enabled
          : DEFAULT_STORE_SETTINGS.aiAssistantEnabled,
      aiAssistantName:
        typeof row.ai_assistant_name === "string" && row.ai_assistant_name.trim()
          ? row.ai_assistant_name.trim()
          : DEFAULT_STORE_SETTINGS.aiAssistantName,
      aiBirthdayEnabled:
        typeof row.ai_birthday_enabled === "boolean"
          ? row.ai_birthday_enabled
          : DEFAULT_STORE_SETTINGS.aiBirthdayEnabled,
      aiBirthdayDiscountNgn:
        row.ai_birthday_discount_ngn !== undefined && row.ai_birthday_discount_ngn !== null
          ? Number(row.ai_birthday_discount_ngn)
          : DEFAULT_STORE_SETTINGS.aiBirthdayDiscountNgn,
      aiBirthdayMinOrderNgn:
        row.ai_birthday_min_order_ngn !== undefined && row.ai_birthday_min_order_ngn !== null
          ? Number(row.ai_birthday_min_order_ngn)
          : DEFAULT_STORE_SETTINGS.aiBirthdayMinOrderNgn,
      aiBirthdayWindowDays:
        typeof row.ai_birthday_window_days === "number"
          ? row.ai_birthday_window_days
          : DEFAULT_STORE_SETTINGS.aiBirthdayWindowDays,
    };
  } catch {
    return DEFAULT_STORE_SETTINGS;
  }
}

export async function getPromoRuntimeState(settings?: StoreSettings): Promise<PromoRuntimeState> {
  const resolvedSettings = settings ?? (await getStoreSettings());
  if (!resolvedSettings.firstOrdersPromoEnabled || resolvedSettings.firstOrdersPromoLimit <= 0) {
    return {
      active: false,
      confirmedOrdersCount: 0,
      remainingSpots: 0,
      limit: resolvedSettings.firstOrdersPromoLimit,
      freeIbadanDelivery: false,
      giftLabel: "",
    };
  }

  const client = readClient();
  if (!client) {
    return {
      ...DEFAULT_PROMO_RUNTIME,
      limit: resolvedSettings.firstOrdersPromoLimit,
      remainingSpots: resolvedSettings.firstOrdersPromoLimit,
      freeIbadanDelivery: resolvedSettings.firstOrdersFreeIbadanDelivery,
      giftLabel: resolvedSettings.firstOrdersGiftLabel,
    };
  }

  try {
    const { data, error } = await client.rpc("get_confirmed_order_count");
    if (error || typeof data !== "number") {
      // Fallback via admin count if RPC isn't migrated yet
      const admin = getSupabaseAdminClient();
      if (admin) {
        const { count } = await admin
          .from("orders")
          .select("id", { count: "exact", head: true })
          .in("payment_status", ["commitment_paid", "paid"]);
        const confirmed = typeof count === "number" ? count : 0;
        const remaining = Math.max(0, resolvedSettings.firstOrdersPromoLimit - confirmed);
        return {
          active: remaining > 0,
          confirmedOrdersCount: confirmed,
          remainingSpots: remaining,
          limit: resolvedSettings.firstOrdersPromoLimit,
          freeIbadanDelivery: resolvedSettings.firstOrdersFreeIbadanDelivery,
          giftLabel: resolvedSettings.firstOrdersGiftLabel,
        };
      }
      return {
        active: true,
        confirmedOrdersCount: 0,
        remainingSpots: resolvedSettings.firstOrdersPromoLimit,
        limit: resolvedSettings.firstOrdersPromoLimit,
        freeIbadanDelivery: resolvedSettings.firstOrdersFreeIbadanDelivery,
        giftLabel: resolvedSettings.firstOrdersGiftLabel,
      };
    }

    const confirmed = Math.max(0, Math.floor(data));
    const remaining = Math.max(0, resolvedSettings.firstOrdersPromoLimit - confirmed);
    return {
      active: remaining > 0,
      confirmedOrdersCount: confirmed,
      remainingSpots: remaining,
      limit: resolvedSettings.firstOrdersPromoLimit,
      freeIbadanDelivery: resolvedSettings.firstOrdersFreeIbadanDelivery,
      giftLabel: resolvedSettings.firstOrdersGiftLabel,
    };
  } catch {
    return DEFAULT_PROMO_RUNTIME;
  }
}

export async function getStoreReviews(): Promise<StoreReview[]> {
  const client = readClient();
  if (!client) return DEFAULT_STORE_REVIEWS;

  try {
    const { data, error } = await client
      .from("store_reviews")
      .select(
        "id,slot_number,is_placeholder,customer_name,customer_location,customer_photo_url,rating,review_text,verified_purchase",
      )
      .eq("active", true)
      .order("slot_number", { ascending: true })
      .limit(10);

    if (error || !data || data.length === 0) return DEFAULT_STORE_REVIEWS;

    return data.map((row) => ({
      id: String(row.id),
      slotNumber: Number(row.slot_number),
      isPlaceholder: Boolean(row.is_placeholder),
      customerName: String(row.customer_name || "[Customer Name]"),
      customerLocation: String(row.customer_location || "Ibadan / Nigeria"),
      customerPhotoUrl: typeof row.customer_photo_url === "string" ? row.customer_photo_url : null,
      rating: Math.min(5, Math.max(1, Number(row.rating || 5))),
      reviewText: String(row.review_text || "[Review Text]"),
      verifiedPurchase: Boolean(row.verified_purchase),
    }));
  } catch {
    return DEFAULT_STORE_REVIEWS;
  }
}

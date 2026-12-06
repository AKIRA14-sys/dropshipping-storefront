import { NextResponse } from "next/server";
import { probeModel } from "@/lib/ai-provider";
import { getAiSettingsRaw } from "@/lib/ai-profile-server";
import { getStoreSettings } from "@/lib/store-settings-server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/assistant/health
 *
 * Reports whether NEZUKO's model is reachable from THIS deployment. Built to
 * answer "the key is in Vercel, why is it still giving canned replies?" without
 * a redeploy-and-guess loop.
 *
 * The API key is never returned — only a prefix and length, which is enough to
 * spot a truncated paste or a stray space.
 */
export async function GET() {
  const [probe, storeSettings, aiRow, admin] = await Promise.all([
    probeModel(),
    getStoreSettings(),
    getAiSettingsRaw(),
    Promise.resolve(getSupabaseAdminClient()),
  ]);

  const migrationsApplied = Boolean(aiRow && "ai_assistant_enabled" in aiRow);

  return NextResponse.json(
    {
      assistant: {
        enabled: storeSettings.aiAssistantEnabled,
        name: storeSettings.aiAssistantName,
        migration011Applied: migrationsApplied,
        databaseConnected: Boolean(admin),
      },
      model: probe,
      // The single line to act on.
      verdict: probe.reachable
        ? `OK — ${probe.model} answered in ${probe.latencyMs}ms.`
        : probe.configured
          ? `Key is present but the request failed (${probe.reason}).`
          : "No API key reached this deployment. Add NVIDIA_API_KEY and redeploy.",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

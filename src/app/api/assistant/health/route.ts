import { NextResponse } from "next/server";
import { describeEngine } from "@/lib/ai-engine";
import { getFishStatus } from "@/lib/ai-adapters";
import { getAiSettingsRaw } from "@/lib/ai-profile-server";
import { getStoreSettings } from "@/lib/store-settings-server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { speechRecognitionMode } from "@/lib/speech-to-text";
import { analyticsSink } from "@/lib/ai-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/assistant/health
 *
 * Reports the whole NEZUKO stack: which free providers are configured and
 * healthy, what the usage counters look like, whether Fish Audio voice is ready,
 * and whether the database is reachable.
 *
 * No API key is ever returned — only a 6-character prefix and length.
 *
 * Query params:
 *   ?probe=1   also make one real model call to confirm the chain works
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const wantsProbe = url.searchParams.get("probe") === "1";

  const [storeSettings, aiRow] = await Promise.all([getStoreSettings(), getAiSettingsRaw()]);
  const admin = getSupabaseAdminClient();
  const engine = describeEngine();
  const tts = getFishStatus();

  let probe: {
    ok: boolean;
    provider: string | null;
    model: string | null;
    reason: string;
    latencyMs: number;
    firstTokenMs: number | null;
    streamed: boolean;
  } | null = null;
  if (wantsProbe && engine.configured) {
    // Imported lazily so a plain health check never spends a request.
    const { runAiTask } = await import("@/lib/ai-engine");
    let firstTokenMs: number | null = null;
    const started = Date.now();
    const result = await runAiTask({
      task: "fast",
      messages: [
        { role: "system", content: "Reply with exactly: pong" },
        { role: "user", content: "ping" },
      ],
      maxTokens: 12,
      temperature: 0,
      timeoutMs: 12_000,
      purpose: "health-probe",
      onDelta: () => {
        if (firstTokenMs === null) firstTokenMs = Date.now() - started;
      },
    });
    probe = {
      ok: result.ok,
      provider: result.provider,
      model: result.model,
      reason: result.ok ? `answered in ${result.latencyMs}ms` : result.reason,
      latencyMs: result.latencyMs,
      firstTokenMs,
      streamed: Boolean(result.streamed),
    };
  }

  const database = await probeDatabase();

  const freeConfigured = engine.providers.filter((provider) => provider.configured && !provider.paid);

  const verdict = !engine.configured
    ? "No free AI provider is configured. Set NVIDIA_API_KEY, GEMINI_API_KEY or OPENROUTER_API_KEY."
    : probe
      ? probe.ok
        ? `OK — ${probe.provider} (${probe.model}) answered in ${probe.latencyMs}ms.`
        : `Providers configured but the probe failed: ${probe.reason}`
      : `Ready — ${freeConfigured.length} free provider(s) configured. Add ?probe=1 to test a live call.`;

  return NextResponse.json(
    {
      assistant: {
        name: storeSettings.aiAssistantName,
        enabled: storeSettings.aiAssistantEnabled,
        databaseConnected: Boolean(admin),
        migration011Applied: Boolean(aiRow && "ai_assistant_enabled" in aiRow),
      },
      database,
      engine: {
        configured: engine.configured,
        freeOnly: engine.freeOnly,
        activeRoute: engine.activeRoute,
        providers: engine.providers.map(({ keyFingerprint: _omit, ...provider }) => ({
          ...provider,
          configured: provider.configured,
        })),
        usage: engine.usage,
        metrics: {
          fallbacks: engine.metrics.fallbacks,
          streamedReplies: engine.metrics.streamedReplies,
          cancelled: engine.metrics.cancelled,
          timeouts: engine.metrics.timeouts,
          lastFirstTokenMs: engine.metrics.lastFirstTokenMs,
        },
        streaming: {
          transport: "ndjson",
          endpoint: "POST /api/assistant with { action: \"chat\", stream: true }",
          providers: engine.providers.filter((provider) => provider.streaming).map((provider) => provider.id),
          activeRouteStreams: engine.activeRoute.streaming,
          timeoutBudgetsMs: { fast: "8000-12000", chat: "12000-15000", reasoning: 20000, vision: 20000 },
        },
        backgroundWrites: {
          failures: analyticsSink.failures,
          lastErrorName: analyticsSink.lastError,
        },
      },
      voice: {
        ttsProvider: "fish-audio",
        model: tts.model,
        configured: tts.configured,
        nezukoVoiceSelected: tts.voiceConfigured,
        keyFingerprint: tts.keyFingerprint,
        sttMode: speechRecognitionMode(),
      },
      probe,
      verdict,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Real round trip to the database, bounded to 3s. Reports a reason code only. */
async function probeDatabase(): Promise<{ configured: boolean; ok: boolean; latencyMs: number | null; reason: string }> {
  const admin = getSupabaseAdminClient();
  if (!admin) return { configured: false, ok: false, latencyMs: null, reason: "not configured" };
  const started = Date.now();
  try {
    const query = admin.from("store_settings").select("id").limit(1).then(({ error }) => error);
    const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 3_000));
    const outcome = await Promise.race([query, timeout]);
    const latencyMs = Date.now() - started;
    if (outcome === "timeout") return { configured: true, ok: false, latencyMs, reason: "timed out after 3s" };
    if (outcome) return { configured: true, ok: false, latencyMs, reason: "query failed" };
    return { configured: true, ok: true, latencyMs, reason: "ok" };
  } catch {
    return { configured: true, ok: false, latencyMs: Date.now() - started, reason: "query threw" };
  }
}

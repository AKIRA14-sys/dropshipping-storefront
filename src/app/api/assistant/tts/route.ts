import { NextResponse } from "next/server";
import {
  describeTtsFailure,
  getFishStatus,
  listFishVoices,
  synthesizeSpeech,
  verifyFishKey,
  type TtsErrorCode,
} from "@/lib/ai-adapters";
import { recordAiUsageEvent } from "@/lib/assistant-analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" } as const;

/**
 * POST /api/assistant/tts
 *
 * Turns NEZUKO's reply into speech with Fish Audio. The key never leaves the
 * server. Voice is an enhancement, never a hard dependency: whatever this route
 * returns, the call UI keeps working and falls back to the device speech voice.
 *
 * Free-only: the model is enforced in the adapter, and the `model` header is
 * always sent explicitly so Fish Audio cannot fall back to a paid tier on us.
 */

/** Maps an internal failure class onto the HTTP status the client sees. */
function statusForCode(code: TtsErrorCode): number {
  switch (code) {
    case "unconfigured":
      return 501;
    case "no_voice":
      return 501;
    case "empty_text":
      return 400;
    case "paid_model_refused":
      return 402;
    case "bad_key":
    case "bad_voice":
      return 502;
    case "rate_limited":
      return 429;
    case "timeout":
      return 504;
    case "model_unavailable":
    case "network":
    case "upstream_error":
    default:
      return 503;
  }
}

export async function POST(request: Request) {
  const requestId = crypto.randomUUID();
  const status = getFishStatus();
  if (!status.configured) {
    await recordAiUsageEvent({
      surface: "storefront",
      agent: "nezuko",
      task: "tts",
      provider: "fish-audio",
      model: status.model ?? "",
      ok: false,
      statusCode: 501,
      reason: "unconfigured",
      latencyMs: 0,
      requestId,
    });
    return NextResponse.json(
      {
        error: describeTtsFailure("unconfigured"),
        code: "tts_unconfigured",
        hint: "Set FISH_API_KEY (server-side only) in Vercel, then redeploy.",
      },
      { status: 501, headers: noStore },
    );
  }
  if (!status.voiceConfigured) {
    await recordAiUsageEvent({
      surface: "storefront",
      agent: "nezuko",
      task: "tts",
      provider: "fish-audio",
      model: status.model ?? "",
      ok: false,
      statusCode: 501,
      reason: "no_voice",
      latencyMs: 0,
      requestId,
    });
    return NextResponse.json(
      {
        error: describeTtsFailure("no_voice"),
        code: "tts_no_voice",
        hint: "Set FISH_VOICE_NEZUKO_REFERENCE_ID in Vercel, then redeploy.",
      },
      { status: 501, headers: noStore },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: noStore });
  }

  const payload = body as { text?: unknown; agent?: unknown };
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text) {
    return NextResponse.json(
      { error: describeTtsFailure("empty_text"), code: "tts_empty_text" },
      { status: 400, headers: noStore },
    );
  }
  // Bounded so a long catalogue dump cannot become a long billable/blocked call.
  if (text.length > 1200) {
    return NextResponse.json({ error: "Text is too long to speak." }, { status: 413, headers: noStore });
  }

  const agent = payload.agent === "zenitsu" ? "zenitsu" : "nezuko";
  const result = await synthesizeSpeech(text, { agent });

  // Fish Audio latency and failures, measured per request. Usage rows never
  // contain the spoken text.
  await recordAiUsageEvent({
    surface: "storefront",
    agent,
    task: "tts",
    provider: "fish-audio",
    model: result.model,
    ok: Boolean(result.ok && result.audio),
    statusCode: result.ok ? 200 : statusForCode(result.code),
    reason: result.ok ? "" : result.code,
    latencyMs: result.latencyMs,
    requestId,
  });

  if (!result.ok || !result.audio) {
    return NextResponse.json(
      {
        error: result.reason || describeTtsFailure(result.code),
        code: `tts_${result.code}`,
        model: result.model,
        // The client uses this to decide whether a retry is worth it.
        retryable: result.code === "timeout" || result.code === "model_unavailable",
      },
      { status: statusForCode(result.code), headers: noStore },
    );
  }

  return new NextResponse(result.audio, {
    status: 200,
    headers: {
      "Content-Type": result.contentType,
      "Content-Length": String(result.audio.byteLength),
      "Cache-Control": "no-store",
      "X-Tts-Model": result.model,
      "X-Tts-Latency-Ms": String(result.latencyMs),
    },
  });
}

/**
 * Lets the client discover whether voice is even possible, and gives the owner a
 * way to find and verify their voice reference ids without hunting through the
 * website.
 *
 *   GET /api/assistant/tts              → availability only
 *   GET /api/assistant/tts?verify=1     → also checks the key against Fish Audio
 *   GET /api/assistant/tts?voices=1     → also lists voices this key can use
 *
 * Never returns the API key. Voice ids are not secret — they identify a public
 * voice model — but they are only listed when a valid key is present.
 */
export async function GET(request: Request) {
  const status = getFishStatus();
  const url = new URL(request.url);
  const wantsVerify = url.searchParams.get("verify") === "1";
  const wantsVoices = url.searchParams.get("voices") === "1";

  const payload: Record<string, unknown> = {
    available: status.configured && status.voiceConfigured && status.freeModel,
    model: status.model,
    freeModel: status.freeModel,
    voiceConfigured: status.voiceConfigured,
    voiceId: status.voiceConfigured ? status.voiceId : null,
  };

  if (!status.freeModel) {
    payload.problem = `FISH_TTS_MODEL is "${status.model}", which is not a free model. Copy the free tier (s3-pro-free) or clear the variable.`;
  }

  if ((wantsVerify || wantsVoices) && status.configured) {
    const check = await verifyFishKey();
    payload.keyCheck = {
      ok: check.ok,
      reason: check.reason,
      scopes: check.scopes,
      balance: check.balance,
    };

    if (wantsVoices && check.ok) {
      const voices = await listFishVoices();
      payload.voices = voices.ok ? voices.voices : { error: voices.reason };
      if (voices.ok) {
        payload.howToUse =
          "Copy the _id of the voice you want, then set FISH_VOICE_NEZUKO_REFERENCE_ID to it in Vercel and redeploy.";
      }
    }
  }

  return NextResponse.json(payload, { headers: noStore });
}

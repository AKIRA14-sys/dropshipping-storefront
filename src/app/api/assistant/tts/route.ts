import { NextResponse } from "next/server";
import { getFishStatus, listFishVoices, synthesizeSpeech, verifyFishKey } from "@/lib/ai-adapters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" } as const;

/**
 * POST /api/assistant/tts
 *
 * Turns NEZUKO's reply into speech with Fish Audio. The key never leaves the
 * server. When Fish Audio is unconfigured or fails, this returns a clear error
 * and the client simply stays in text mode — voice is an enhancement, never a
 * hard dependency.
 *
 * The free `s2.1-pro-free` model is enforced in the adapter; the paid model is
 * refused there unless AI_ALLOW_PAID is explicitly true.
 */
export async function POST(request: Request) {
  const status = getFishStatus();
  if (!status.configured) {
    return NextResponse.json(
      {
        error: "Voice is not configured yet.",
        code: "tts_unconfigured",
        hint: "Set FISH_API_KEY and FISH_VOICE_NEZUKO_REFERENCE_ID.",
      },
      { status: 501, headers: noStore },
    );
  }
  if (!status.voiceConfigured) {
    return NextResponse.json(
      {
        error: "No NEZUKO voice has been selected yet.",
        code: "tts_no_voice",
        hint: "Pick a voice in the Fish Audio Voice Library and set FISH_VOICE_NEZUKO_REFERENCE_ID.",
      },
      { status: 503, headers: noStore },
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
    return NextResponse.json({ error: "Nothing to speak." }, { status: 400, headers: noStore });
  }
  // Bounded so a long catalogue dump cannot become a long billable/blocked call.
  if (text.length > 1200) {
    return NextResponse.json({ error: "Text is too long to speak." }, { status: 413, headers: noStore });
  }

  const agent = payload.agent === "zenitsu" ? "zenitsu" : "nezuko";
  const result = await synthesizeSpeech(text, { agent });

  if (!result.ok || !result.audio) {
    return NextResponse.json(
      { error: result.reason || "Voice is temporarily unavailable.", code: "tts_failed" },
      { status: 503, headers: noStore },
    );
  }

  return new NextResponse(result.audio, {
    status: 200,
    headers: {
      "Content-Type": result.contentType,
      "Cache-Control": "no-store",
      "X-Tts-Latency-Ms": String(result.latencyMs),
    },
  });
}

/**
 * Lets the client discover whether voice is even possible, and gives the owner a
 * way to find their voice reference ids without hunting through the website.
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
    available: status.configured && status.voiceConfigured,
    model: status.model,
    voiceConfigured: status.voiceConfigured,
  };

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

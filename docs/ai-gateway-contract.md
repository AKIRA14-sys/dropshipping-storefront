# NEXTVO AI Gateway — Contract and Configuration

Audience: whoever maintains the storefront AI, and the agent building
`AKIRA14-sys/nextvo-admin` (Zenitsu).

Status: **implemented inside the storefront** as a shared, reusable library.
The admin gateway does not exist yet, so this document defines the contract both
sides must satisfy. Nothing here assumes a service that has not been built.

---

## 1. Architecture as it stands today

```
NezukoPanel (text)  ─┐
NezukoCall (voice)  ─┼─→ /api/assistant  ─→ ai-engine.ts (routing, limits, fallback)
                    │                            │
                    │                            ├─→ ai-adapters.ts ─→ NVIDIA / Gemini / OpenRouter / Groq
                    │                            └─→ ai-respond.ts (catalogue-grounded reply building)
                    └─→ /api/assistant/tts ─→ ai-adapters.ts ─→ Fish Audio
```

There is **one** provider system: `src/lib/ai-adapters.ts` + `src/lib/ai-engine.ts`.
The old single-provider file `src/lib/ai-provider.ts` is now a thin compatibility
shim over it, so no caller was broken and no second engine exists.

Zenitsu must use the same two modules. Do not write new vendor integrations.

---

## 2. Verified models and endpoints

Checked against live provider documentation on **2026-12-04**. Re-verify before
changing anything; free tiers move.

### NVIDIA NIM — primary reasoning

| Field             | Value                                                                               |
| :---------------- | :---------------------------------------------------------------------------------- |
| Base URL          | `https://integrate.api.nvidia.com/v1`                                               |
| Endpoint          | `POST /chat/completions`                                                            |
| Auth              | `NVIDIA_API_KEY` (server only)                                                      |
| Reasoning model   | `nvidia/nemotron-3.5-lightning-30b-a3b`                                             |
| Chat / fast model | `nvidia/nemotron-3.5-bolt-e4b`                                                      |
| Cost              | Free NIM endpoint (developer programme). Production self-hosting is paid — see §10. |

Both IDs appear in NVIDIA's NIM LLM API reference and on build.nvidia.com marked
"NVIDIA Free Endpoint".

### Google Gemini — fast conversational

| Field               | Value                                              |
| :------------------ | :------------------------------------------------- |
| Base URL            | `https://generativelanguage.googleapis.com/v1beta` |
| Endpoint            | `POST /models/{model}:generateContent`             |
| Auth                | `GEMINI_API_KEY` (server only)                     |
| Fast / chat model   | `gemini-3.1-flash-lite`                            |
| Reasoning / compare | `gemini-3.5-flash-lite`                            |
| Cost                | Free tier, no billing account required             |

**Correction to the brief:** the secondary `gemini-2.5-flash` was **shut down on
2026-12-01, three days before this build**, including for projects that had
already used it. Enabling it would have failed every call. `gemini-3.5-flash-lite`
is its successor and is free-tier, so that is what is configured.

`gemini-3.1-flash-lite` is itself scheduled for shutdown on **2027-05-07**, when
Google's replacement is `gemini-3.5-flash-lite`. Move before then.

### OpenRouter — free routing

| Field    | Value                                  |
| :------- | :------------------------------------- |
| Base URL | `https://openrouter.ai/api/v1`         |
| Endpoint | `POST /chat/completions`               |
| Auth     | `OPENROUTER_API_KEY` (server only)     |
| Model    | `openrouter/free` (Free Models Router) |
| Cost     | $0                                     |

The router picks a **different free model per request**. The resolved model is
returned in the response `model` field and recorded in `ai_usage_events.model` —
which is why that column exists. Rate limits: 20 req/min, and 50 req/day until
$10 of lifetime credit has been purchased, then 1,000/day.

**Why it is last in every policy:** the 50/day cap is the tightest of the three,
so spending it first would strand users when NVIDIA or Gemini is briefly down.

### Groq — prepared, disabled

Adapter implemented at `https://api.groq.com/openai/v1`. **Not activated.**
`groqAdapter.paid` is `true` unless `AI_ENABLE_GROQ=true`, and the router refuses
any adapter whose `paid` is true. Activating it requires an owner decision that
the endpoint really is zero-cost for this account.

---

## 3. Free-only enforcement

The guarantee is structural, not a prompt:

1. Each adapter declares `paid: boolean`.
2. `runAiTask` **skips any adapter with `paid === true`**, before checking
   whether a key exists, and records `"skipped — marked paid under the free-only
policy"` in the attempt log.
3. `prefer: ["groq"]` cannot override it — there is no code path that calls a
   paid adapter.
4. Fish Audio's adapter refuses any model that is not on the free tier
   (`s3-pro-free`, or the previous generation's `s2.1-pro-free`) unless
   `AI_ALLOW_PAID=true`.
5. No `models` fallback array containing paid IDs is ever sent to OpenRouter.
   `openrouter/free` alone falls back only to other free models.

`AI_ALLOW_PAID=true` exists as a deliberate, auditable escape hatch. It is
**unset by default** and should stay unset.

---

## 4. Task routing

| Task           | Order                        | Typical use                                    |
| :------------- | :--------------------------- | :--------------------------------------------- |
| `reasoning`    | NVIDIA → Gemini → OpenRouter | product comparison, multi-constraint questions |
| `chat`         | Gemini → NVIDIA → OpenRouter | normal conversation                            |
| `fast`         | Gemini → NVIDIA → OpenRouter | short replies, health probe                    |
| `compare`      | NVIDIA → Gemini → OpenRouter | explicit "compare these two"                   |
| `voice-script` | Gemini → NVIDIA → OpenRouter | short spoken answers                           |

Anything configured but not named in a policy is appended as a final fallback.

Unset `OPENROUTER_MODEL` / `NVIDIA_MODEL_*` / `GEMINI_MODEL_*` override the
defaults above without a code change.

---

## 5. Call `runAiTask` (TypeScript)

```ts
import { runAiTask } from "@/lib/ai-engine";

const result = await runAiTask({
  task: "reasoning", // reasoning | chat | fast | compare | voice-script
  messages: [
    { role: "system", content: "…" },
    { role: "user", content: "…" },
  ],
  temperature: 0.4,
  maxTokens: 400,
  timeoutMs: 20_000,
  prefer: ["nvidia"], // optional, still free-only
  purpose: "nezuko-reply", // breadcrumb for logs
});
```

```ts
interface AiRunResult {
  ok: boolean;
  content: string | null;
  provider: "nvidia" | "gemini" | "openrouter" | "groq" | null;
  model: string | null; // resolved model, not the requested one
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  latencyMs: number;
  reason: string; // customer-safe when ok === false
  attempts: { provider: string; model: string; ok: boolean; reason: string; latencyMs: number }[];
  limited?: "daily" | "task";
}
```

`attempts` never contains a key. It is safe to log and to return to a health
endpoint.

---

## 6. HTTP contract

### 6.1 Storefront chat (existing, unchanged shape)

```
POST /api/assistant
{ "action": "chat", "deviceToken": "…", "message": "…",
  "history": [{ "role": "user", "content": "…" }],
  "page": "/products/x", "productSlug": "x" }
```

→ `{ reply, products[], handoff, source: "model" | "local", credit, whatsappNumber }`

`source` is the important field: `"model"` means a provider answered,
`"local"` means the deterministic catalogue fallback ran.

### 6.2 Text-to-speech

```
POST /api/assistant/tts   { "text": "…", "agent": "nezuko" }
→ 200 audio/mpeg | 501 tts_unconfigured | 503 tts_no_voice | 503 tts_failed | 413 too long

GET /api/assistant/tts
→ { "available": boolean, "model": "s3-pro-free", "voiceConfigured": boolean }
```

### 6.3 Diagnostics

```
GET /api/assistant/health          → config, provider health, counters, verdict
GET /api/assistant/health?probe=1  → the above plus one real model call
```

### 6.4 What the Admin gateway must expose

If the storefront is later pointed at a separate gateway via
`NEXT_PUBLIC_AI_GATEWAY_URL`, these semantics must be preserved:

| Requirement        | Rule                                                                                                                                                          |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Request            | JSON `{ task, messages, maxTokens?, temperature?, purpose? }`                                                                                                 |
| Response           | JSON `AiRunResult` exactly as §5, including `attempts` and `limited`                                                                                          |
| Auth               | Customer JWT or device token in `Authorization`; never a provider key                                                                                         |
| Streaming          | `text/event-stream`, one `data: {"delta":"…"}` per chunk, terminated by `data: [DONE]`. Non-streaming must stay supported — voice relies on complete replies. |
| Rate limited       | `429` + `Retry-After` seconds + `{ error, code: "rate_limited" }`                                                                                             |
| All providers down | `503` + `{ error, code: "providers_unavailable" }`, never a paid fallback                                                                                     |
| Usage exhausted    | `429` + `{ error, code: "usage_limit" }`                                                                                                                      |
| Product context    | Sent as system-prompt text built server-side; the gateway must not accept arbitrary SQL or table names from the client                                        |
| Session id         | Client-generated UUID in `X-Session-Id`, echoed back and stored on usage rows                                                                                 |
| Voice              | Gateway serves `runAiTask` only. TTS stays on `/api/assistant/tts`.                                                                                           |

`NEXT_PUBLIC_AI_GATEWAY_URL` is only ever the **public endpoint address**. It must
never carry a key.

---

## 7. Usage limits

Two layers, both in `ai-engine.ts`:

| Limit                             | Default                           | Env                      |
| :-------------------------------- | :-------------------------------- | :----------------------- |
| Global requests/day               | 2000                              | `AI_DAILY_REQUEST_LIMIT` |
| `reasoning`/day                   | 400                               | constant                 |
| `chat`/day                        | 1200                              | constant                 |
| `fast`/day                        | 1200                              | constant                 |
| `compare`/day                     | 300                               | constant                 |
| `voice-script`/day                | 400                               | constant                 |
| Attempts per provider per request | 2                                 | constant                 |
| Circuit breaker                   | 4 consecutive failures → 60s skip | constant                 |

**Honest limitation:** counters live in module memory. On Vercel every serverless
instance has its own, so these stop runaway loops per instance but are not a
global ledger. Durable accounting is `ai_usage_events` (migration 013), written
best-effort. If a hard global cap is ever needed, move the counter into Postgres
and read it before routing.

---

## 8. Fish Audio (text-to-speech)

Separate from the LLM router on purpose: different key, different failure mode,
different cost model.

| Field        | Value                                     |
| :----------- | :---------------------------------------- |
| Endpoint     | `POST https://api.fish.audio/v1/tts`      |
| Auth         | `Authorization: Bearer $FISH_API_KEY`     |
| Model header | `model: s3-pro-free`                      |
| Voice        | `reference_id` = the owner's chosen voice |
| Format       | `mp3`, 128 kbps                           |

Verified against <https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech>.
The docs list `s3-pro-free` and `s2.1-pro-free` among valid `model` header values
and note that an omitted or unrecognised value silently falls back to the **paid**
`s3-pro`. NEXTVO therefore pins `s3-pro-free`, always sends the header, and refuses
any non-free value — which is exactly why the adapter validates the model string
before sending, and why `FISH_TTS_MODEL` must never be left blank in a way that
could produce a paid request.

### Owner setup

1. Sign in at <https://fish.audio/>.
2. Open the Voice Library and choose a voice. Check its licence permits this use.
3. Copy its **reference id** (the model id, not the display name).
4. Set `FISH_VOICE_NEZUKO_REFERENCE_ID` in Vercel.
5. Optionally pick a different voice for `FISH_VOICE_ZENITSU_REFERENCE_ID`.
6. Redeploy, then `GET /api/assistant/tts` should return `available: true`.

No voice id is hardcoded anywhere. While the voice is unset, `/api/assistant/tts`
returns `503 tts_no_voice` and the call UI falls back to the device's own speech
synthesis, then to text.

**Fair use:** the free model has no uptime or latency guarantee. Never promise a
customer instant voice.

---

## 9. Speech-to-text

Mode is chosen at runtime by `src/lib/speech-to-text.ts`.

**Default: the browser's Web Speech API.** Free, no key, no audio leaves the
device to our servers, works on Chrome/Android and Safari/iOS. Not available on
Firefox. `STT_PROVIDER=server` switches the seam; no vendor is implemented.

Evaluation for the owner to decide (not enabled, not chosen):

| Provider       | Free allowance             | Notes                                                            |
| :------------- | :------------------------- | :--------------------------------------------------------------- |
| Web Speech API | Free, unlimited            | iOS requires a gesture per session; Chrome sends audio to Google |
| Groq Whisper   | Free tier, generous limits | Very fast, cheap; audio leaves the server                        |
| OpenAI Whisper | Paid                       | Accurate; not free-only                                          |
| Deepgram       | $200 credit                | Strong streaming; then paid                                      |
| AssemblyAI     | Free credit                | Good accuracy; then paid                                         |

Recommendation: **stay on the browser API** until voice usage justifies a
server vendor. It costs nothing, needs no key, and keeps customer audio off our
infrastructure — which is also the better privacy position.

---

## 10. What is genuinely free (read before promising anything)

- **NVIDIA NIM hosted endpoints** are free for development and testing under the
  Developer Programme. Production self-hosting is NVIDIA AI Enterprise, listed
  at roughly $4,500/GPU/year. If NEXTVO's volume ever outgrows the free endpoint,
  that is a paid commitment the owner must approve — it is not automatic.
- **Gemini free tier** is free but Google may use submitted content to improve
  its products. **Do not send customer names, phone numbers, addresses or order
  details** to Gemini. `ai-context.ts` already builds prompts from catalogue and
  settings data only.
- **OpenRouter `openrouter/free`** is free with a low daily cap.
- **Fish Audio `s3-pro-free`** is free under fair use with no uptime guarantee.

---

## 11. Security rules encoded

| Rule                                   | Where enforced                                                                                       |
| :------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| No provider key in the browser         | `import "server-only"` on both engine files; keys read only in `ai-adapters.ts`                      |
| No key in logs or health output        | `fingerprintOf()` returns 6 chars + length                                                           |
| No customer personal data to providers | `ai-context.ts` composes prompts from catalogue/settings; `ai_usage_events` stores no message bodies |
| No admin/supplier data                 | NEZUKO's tool surface is the catalogue and store settings only                                       |
| No autonomous orders or payments       | The assistant can explain checkout; it cannot call it                                                |
| Microphone needs a tap                 | `getUserMedia` runs inside the Answer handler, never on mount                                        |
| No recording by default                | `ai_voice_sessions.recording_consented` defaults false; the browser API is not recorded              |
| Declines respected                     | `call-session.ts` 7-day cooldown, 24h after answering                                                |

---

## 12. Environment variables

Server-only (never prefix with `NEXT_PUBLIC_`):

```
NVIDIA_API_KEY=
NVIDIA_MODEL_REASONING=nvidia/nemotron-3.5-lightning-30b-a3b
NVIDIA_MODEL_CHAT=nvidia/nemotron-3.5-bolt-e4b

GEMINI_API_KEY=
GEMINI_MODEL_FAST=gemini-3.1-flash-lite
GEMINI_MODEL_REASONING=gemini-3.5-flash-lite

OPENROUTER_API_KEY=
OPENROUTER_MODEL=openrouter/free

GROQ_API_KEY=
AI_ENABLE_GROQ=false

FISH_API_KEY=
FISH_TTS_MODEL=s3-pro-free
FISH_VOICE_NEZUKO_REFERENCE_ID=
FISH_VOICE_ZENITSU_REFERENCE_ID=

AI_ALLOW_PAID=false
AI_DAILY_REQUEST_LIMIT=2000
```

Public address only:

```
NEXT_PUBLIC_AI_GATEWAY_URL=
```

---

## 13. Verifying a deployment

```bash
curl -s https://<site>/api/assistant/health | jq
curl -s "https://<site>/api/assistant/health?probe=1" | jq .probe
curl -s https://<site>/api/assistant/tts | jq
```

A healthy deployment shows `engine.configured: true`,
`usage.freeOnly: true`, at least one provider with `configured: true`,
and the probe reporting a real model name.

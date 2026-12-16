# NEZUKO voice-session persistence & AI usage analytics — Stage 3 delivery

Status: **implemented in the storefront; NOT active in production.** Migration 013
(`supabase/migrations/013_nezuko_voice_and_usage.sql`) is still marked **NOT APPLIED**
in the repository and has **not** been run against production. Until it is reviewed
and applied manually, every analytics write is dropped with a clear server-side
diagnostic and the API reports `recorded: false` — nothing pretends to be saved.

## 1. Files inspected (Part 1 audit)

| File                                                      | Finding                                                                                                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/components/assistant/NezukoCall.tsx`                 | Call phase machine (ringing → live → ended); answer/decline/end handlers; browser speech recognition; Fish Audio via `/api/assistant/tts` with device-voice fallback. No persistence. |
| `src/components/assistant/NezukoPanel.tsx`                | Chat/onboarding UI; chat turns already persisted server-side via `/api/assistant`.                                                                                                    |
| `src/components/assistant/NezukoInvitationHost.tsx`       | The single place an automatic invitation is offered (`claimInvitationSlot` latch, StrictMode-safe). No persistence.                                                                   |
| `src/lib/call-session.ts`                                 | Pure invitation policy (offered/declined/answered/ignored semantics) over localStorage cooldown stamps. Nothing server-side.                                                          |
| `src/app/api/assistant/route.ts`                          | Chat/bootstrap/save-profile/messages/read-message/forget-me; demo mode without a database.                                                                                            |
| `src/app/api/assistant/tts/route.ts`                      | Fish Audio proxy; measures `latencyMs` and failure codes; never persisted.                                                                                                            |
| `src/lib/ai-profile-server.ts`                            | `saveTurn` → `ai_chat_messages` (chat history IS persisted, migration 011); `deleteProfile` = Forget Me.                                                                              |
| `src/lib/ai-adapters.ts`                                  | Provider adapters return `{ok, content, model, usage, latencyMs}` / `{status, reason}`; Fish `TtsResult` includes `latencyMs` + failure class.                                        |
| `src/lib/ai-respond.ts`                                   | `answerAsNezuko` → `runAssistantModel` → engine; always falls back to a deterministic local answer.                                                                                   |
| `src/lib/ai-engine.ts` (via `ai-provider.ts`)             | Routing, free-only enforcement, retries, fallback, circuit breaker; `AiRunResult.attempts[]` already collects per-attempt provider/model/ok/reason/latency — in memory only.          |
| `supabase/migrations/011_nezuko_ai_assistant.sql`         | `ai_customer_profiles` (raw device token by design), `ai_chat_messages`, messages/credits.                                                                                            |
| `supabase/migrations/013_nezuko_voice_and_usage.sql`      | `ai_usage_events`, `ai_voice_sessions`, profile preference columns, retention helpers. Marked **NOT APPLIED**.                                                                        |
| `docs/nezuko-assistant.md`, `docs/ai-gateway-contract.md` | The contract already documented `ai_usage_events` as the intended durable ledger ("written best-effort").                                                                             |

Audit answers: (1) no voice-session events were recorded anywhere server-side;
(2) none of offered/declined/ignored/answered/ended/failed were persisted; (3) provider
attempts and fallbacks existed only as in-memory `attempts[]` + console logs; (4) Fish
Audio latency/failures were measured but not persisted; (5) chat history IS persisted
(`ai_chat_messages` via `saveTurn`); (6) migration 013 had zero application code;
(7) `ai-engine.attempts[]`, `call-session.ts`'s event semantics and the analytics
contract docs already covered part of the groundwork.

## 2. Files changed / added

**Added**

- `src/lib/assistant-analytics.ts` — server-only analytics writes (hashed device token,
  idempotent voice-session state machine, usage-event writer, missing-migration
  diagnostics, Forget Me cleanup helper).
- `src/app/api/assistant/voice-session/route.ts` — `POST /api/assistant/voice-session`.
- `src/lib/voice-session-client.ts` — fire-and-forget browser tracker.
- `tests/unit/assistant-analytics.test.ts`, `tests/unit/ai-usage-recording.test.ts`,
  `tests/components/voice-session-tracking.test.tsx`.
- `docs/nezuko-voice-analytics.md` (this report).

**Changed**

- `src/lib/ai-engine.ts` — one `ai_usage_events` row per real provider attempt
  (success/failure/fallback), keyed by `requestId`.
- `src/lib/ai-provider.ts` — threads `requestId`/`surface`/`agent`; health probe logs as `system`.
- `src/lib/ai-respond.ts` — accepts a `requestId` for correlation.
- `src/app/api/assistant/route.ts` — generates a correlation id per chat; Forget Me
  also clears voice-session rows.
- `src/app/api/assistant/tts/route.ts` — records every Fish Audio outcome (including
  "unavailable"), with latency and failure class.
- `src/lib/ai-profile-server.ts` — `deleteProfile` extends to voice-session cleanup.
- `src/components/assistant/NezukoCall.tsx`, `NezukoInvitationHost.tsx` — lifecycle
  event tracking (offered/declined/ignored/answered/ended/failed). No visual changes.

## 3. New API endpoints

- `POST /api/assistant/voice-session` — writes one lifecycle event. Idempotent;
  responds `{ ok, recorded }` and never exposes analytics to readers. Service-role
  write path only; the tables themselves are RLS-locked to `service_role`.

## 4. Existing functionality reused

`getSupabaseAdminClient` (server-only service role), `DEVICE_TOKEN_PATTERN` +
`readAssistantDeviceToken`, `call-session.ts` decision/claim semantics (untouched),
`ai-engine` `attempts[]` metadata, `TtsResult.latencyMs`/failure classes,
`saveTurn` chat persistence, Forget Me (`forget-me` action), the demo-mode fallback.

## 5. Behaviour summary

**Voice sessions** (`ai_voice_sessions`, schema states: offered/declined/ignored/answered/ended/failed):

- offered → row created (idempotent insert; StrictMode duplicates are no-ops);
- declined / ignored → only from `offered`; "Not now"/Escape = ignored, never declined;
- answered → only when the customer answers (manual calls create the row here);
- ended → from `answered`, with `duration_seconds` computed server-side;
- failed → key-free reason (`microphone-blocked`, `no-microphone`, `speech-unsupported`);
- stored: session id, profile id (lookup only — never created), auth user id when a
  bearer token is present, **SHA-256 device-token hash only**, agent, state, timestamps,
  duration, failure reason, STT provider (`browser`), TTS provider/model, and
  `recording_consented = false` (the storefront never records audio).

**AI usage** (`ai_usage_events`): one row per real provider attempt — surface, agent,
task, provider, model, ok, HTTP status (failures), safe reason, latency, token counts
**only when the provider supplied them**, and a per-request correlation id. Covers chat
requests, fallback attempts, retries, provider timeouts/rate limits, successful
responses, TTS requests and Fish Audio failures. No prompts, completions, keys or
audio ever stored.

## 6. Database migration requirements

1. Review `supabase/migrations/013_nezuko_voice_and_usage.sql` (idempotent,
   non-destructive).
2. Apply it manually to the production Supabase project (SQL editor or `psql`).
3. Verify: `\d public.ai_voice_sessions`, `\d public.ai_usage_events`, and confirm RLS
   is enabled with `service_role`-only policies.
4. Only then do analytics become active. Until that verification, production analytics
   must be treated as **inactive**; the app logs `[analytics] … migration 013 is NOT
APPLIED …` when rows are dropped.

Missing-migration behaviour: no crash, no broken NEZUKO, no fake saves — the API
answers `recorded: false`, the server logs a once-per-table diagnostic, and the
customer experience is unchanged.

## 7. Tests and results

14 regression scenarios (invitation offered / declined / ignored / answered / ended /
failed, duplicate events, missing migration, provider success / failure / fallback,
Fish Audio unavailable, analytics write failure never breaks chat, no raw device token
or conversation content in analytics) across `tests/unit/assistant-analytics.test.ts`,
`tests/unit/ai-usage-recording.test.ts` and `tests/components/voice-session-tracking.test.tsx`.
Pipeline results are recorded in the pull request (format:check, lint, typecheck,
`npm test`, build).

## 8. Remaining limitations

- Navigation-away while the invitation is still ringing is not recorded as `ignored`
  (only explicit dismissals are; unmount-tracking would break under React StrictMode).
- The in-memory per-instance usage counters in `ai-engine.ts` are unchanged; the
  durable ledger is `ai_usage_events`.
- `ai_voice_sessions.yes_count/no_count` (migration 013) have no product surface yet
  and stay at their defaults.
- Chat transcripts remain in `ai_chat_messages` (migration 011 design, retention via
  profile deletion / FK cascade) and are out of scope here; voice analytics never
  receive transcripts.
- Analytics columns cannot be queried from the storefront; reading them is reserved
  for a future admin dashboard via `get_ai_usage_summary` (service role).

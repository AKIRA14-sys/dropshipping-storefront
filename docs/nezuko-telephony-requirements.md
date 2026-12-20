# NEZUKO outgoing telephone calls — telephony requirements (Part 13)

**Status: interface + scheduling shipped; telephony provider NOT configured. No
telephone call has ever been placed, simulated, or faked.** NEZUKO never claims
a call happened that a provider did not confirm.

## What already exists

- `nezuko_schedules` (migration **015, PROPOSED — apply by hand**) stores
  `outgoing_call` schedules with the customer's explicit
  `consent_outgoing_call`, recipient name/number, purpose, date, time and
  timezone (`Africa/Lagos` default).
- `nezuko_outgoing_calls` (same migration) is the provider-status ledger. Its
  status vocabulary is exactly: `scheduled, ready, initiating, ringing,
answered, completed, no_answer, busy, failed, cancelled` — statuses move only
  when the provider reports them.
- The schedules runner (`/api/nezuko-schedules/run`) **skips**
  `outgoing_call` rows and reports them as `skipped_outgoing_calls`; it never
  fabricates call activity.
- The Nezuko settings area lets the customer create, review, pause and cancel
  outgoing-call schedules and gives consent per schedule.

## What a real provider must support (Nigeria)

| Requirement                                                                                               | Why                                                                      |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Outbound voice API with **verified caller IDs** for Nigerian numbers                                      | Customers reject unknown callers; unverified numbers get flagged as spam |
| Programmable webhooks (call status callbacks per state)                                                   | Statuses in our ledger must mirror provider truth                        |
| Nigeria availability + local pricing + regulatory compliance (NCC rules, NDPR for call recording/consent) | Legal operation from/to Nigerian numbers                                 |
| AI voice integration (streaming STT/TTS or SIP bridge)                                                    | The call must be NEZUKO's voice, identified as an AI assistant           |
| Opt-out / Do-Not-Call handling                                                                            | Opt-outs must be respected permanently                                   |
| Usage-based billing with hard spend caps                                                                  | Charges never exceed the owner-approved budget                           |

Candidate providers to evaluate (none integrated): **Twilio** (Nigeria voice
supported; number verification + webhooks mature), **Termii** (Nigerian
provider, local routes), **Africa's Talking** (Nigeria coverage), **Vonage**.

## Exact configuration needed before the first call (never commit these)

```
TELEPHONY_PROVIDER=twilio|termii|africastalking|vonage
TELEPHONY_ACCOUNT_SID=…            # server-side only
TELEPHONY_AUTH_TOKEN=…             # server-side only
TELEPHONY_CALLER_ID=…              # verified outbound number
NEZUKO_CRON_SECRET=…               # protects /api/nezuko-schedules/run
TELEPHONY_WEBHOOK_SECRET=…         # validates provider callbacks
```

Deployment steps once credentials are approved by the owner:

1. Apply migration 015 by hand (same procedure as 014).
2. Set the environment variables in Vercel project settings (server-side).
3. Verify the caller ID with the provider per their KYC process.
4. Implement `src/lib/nezuko-telephony.ts` (marked PROVISIONAL until then):
   `initiateCall(schedule) → providerCallSid`, `handleStatusWebhook(event)`.
5. Wire webhook route `/api/nezuko-telephony/webhook` → updates
   `nezuko_outgoing_calls.status` **only** from provider callbacks.
6. Enable the schedule kinds in the settings UI (feature flag).

## Hard rules (enforced in code and policy)

- Never place a call without the schedule owner's explicit consent recorded
  on the schedule row; respect every opt-out immediately.
- Never call scraped, guessed, or third-party numbers — only numbers the
  customer entered for themselves/their contacts with consent.
- Always identify the call as an AI assistant calling on behalf of the
  customer (no disguise as a human).
- Never auto-dial emergency numbers; block them in validation.
- No repeated no-answer calling: after `no_answer`, require the customer to
  re-confirm before any retry.
- Charges: no subscription is purchased and no call is placed until the owner
  approves the provider and budget. This document records what is missing —
  it does not authorize spending.

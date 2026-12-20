# NEZUKO Master Upgrade — Part 1 Audit (2026-12-12)

Scope: existing storefront NEZUKO implementation, verified by reading the code and running the
test suite (baseline **357/357 green** before any changes). Admin repo inspected read-only for
contracts. Historical findings in the assignment re-checked against the current tree.

## Existing architecture (what is real and working)

| Area                                                                                                                                 | Where                                                                 | State                               |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ----------------------------------- |
| AI engine (task routing, free providers: NVIDIA/Gemini/OpenRouter, retries, limits, usage events)                                    | `src/lib/ai-engine.ts`, `ai-adapters.ts` (848 lines)                  | Working                             |
| Answer pipeline (intents, model, hallucination guard)                                                                                | `src/lib/ai-respond.ts`, `ai-context.ts`                              | Working                             |
| Anti-hallucination guardrails (unknown prices blocked, supplier-name block, handoff)                                                 | `ai-context.ts` `guardReply`/`needsHandoff`                           | Working                             |
| Chat API (`bootstrap/save-profile/messages/read-message/forget-me/chat`)                                                             | `src/app/api/assistant/route.ts`                                      | Working                             |
| Profiles (`ai_customer_profiles` via `findOrCreateProfile`, birthday credit, messages)                                               | `src/lib/ai-profile-server.ts`, migration 011                         | Working (see gaps)                  |
| Chat UI                                                                                                                              | `src/components/assistant/NezukoPanel.tsx` (531 lines)                | Working                             |
| Onboarding UI                                                                                                                        | `NezukoOnboarding.tsx`                                                | Working                             |
| Browser call + incoming invitation + cooldowns                                                                                       | `NezukoCall.tsx` (748), `NezukoInvitationHost.tsx`, `call-session.ts` | Working (tests pin cooldown rules)  |
| TTS: Fish Audio (`FISH_API_KEY`, `FISH_VOICE_NEZUKO_REFERENCE_ID`, `FISH_TTS_MODEL`) with device-voice fallback + config diagnostics | `src/app/api/assistant/tts/route.ts`                                  | Working + diagnostics               |
| STT                                                                                                                                  | `src/lib/speech-to-text.ts`                                           | Working                             |
| Voice sessions / usage analytics                                                                                                     | `voice-session-client.ts`, `assistant-analytics.ts`, migration 013    | Working (013 is user-side to apply) |
| Cart add from chat card (re-verified against live catalogue)                                                                         | `NezukoPanel.tsx` `addToCart`                                         | Working, limited                    |

## Root causes of reported problems (verified in code)

1. **"Only one product / small subset recommended"** — `answerAsNezuko` caps model replies at 3
   cards and `searchProducts(..., limit=4)`; local search is keyword-only with no pagination,
   counts, filters, or "show more". Search does run over the full loaded catalogue
   (`getCatalog()` pages up to 5,000 published items), so breadth exists — ranking/UX does not.
2. **No product-page mode** — `context.page.productSlug` only appends one prompt line
   ("The shopper is currently viewing…"). No structured product context (variants, specs,
   fulfilment/pre-order, delivery), no quick questions, no product panel heading.
3. **No conversational cart tools** — one client-side add button that auto-picks
   `variants[0]` (wrong per spec: required variants must be chosen/asked). No remove/update/
   summarise, no confirmation flow, no server-side tool layer.
4. **No scheduling / settings area / outgoing-call interface** (Parts 12–13 absent entirely).
5. **AI is not pre-order aware** (PR #23 landed `preorder-contract` after the AI was written):
   nothing feeds fulfilment type/estimates into NEZUKO's answers.
6. **Historical findings re-checked**: `ai_customer_profiles` integration is real
   (`findOrCreateProfile` + `ai-profile-server.ts`, migration 011 exists and is in history);
   the in-memory `ai-demo-store.ts` fallback activates ONLY when no service-role client is
   configured (local preview) — documented behaviour, not a bug. Migration 013 exists in-tree
   (voice/usage); applying it is user-side. Call cooldowns (7-day decline / 24-hour answer)
   are implemented and pinned by `nezuko-invitation` tests — preserved deliberately.

## Non-goals confirmed

No general web search (rule 9). No separate chatbot/cart/order systems. No Zenitsu/Admin
permissions for NEZUKO. No fabricated specs/prices/tracking. No phone calls without a real,
configured telephony provider (Part 13 → interface + documented requirement, never faked).

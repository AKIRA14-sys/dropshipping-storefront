# NEZUKO — the NEXTVO in-store assistant

NEZUKO is the AI that lives **inside the storefront**: a bubble bottom-left, next to the WhatsApp button. It answers delivery, Pay on Delivery, returns and stock questions from real store data, remembers the customer, and sends a birthday gift.

Migration: `supabase/migrations/011_nezuko_ai_assistant.sql`
Run it once in the Supabase SQL Editor (after 010).

---

## 1. What the customer sees

**First open — 4 short steps, each skippable**

1. Name ("what should I call you?")
2. Birthday — day + month required together, **year optional** (used only for age-appropriate picks)
3. What they shop for — category chips + budget band
4. State (+ optional marketing consent checkbox)

Then: _"Nice to meet you, Tunde 👋 I'll keep an eye out for things you'll like."_
**My details** in the panel reopens the same steps, pre-filled. **Forget me** deletes the profile, chat history and consent.

**Chat**

- Contextual greeting: product page, home, checkout and `/track` each get a different opener.
- Quick chips: `Delivery to my area` · `Can I pay on delivery?` · `Is it original?` · `Send me a video` · `Return policy`
- Product cards inside replies with **Add** (re-verified against the live catalogue before entering the cart).
- Automatic handoff to Akira on WhatsApp for refunds, complaints, haggling or anything outside the store.
- Chat history is kept in `sessionStorage` only; nothing is written to the device permanently.

**Messages tab**

In-app only — no WhatsApp marketing, because there is no approved message template category for it and the store's number must stay in good standing.

**Birthday**

- A greeting message appears in the Messages tab during the birthday window.
- A **₦1,000 credit** (minimum order ₦10,000) is created automatically, usable for **7 days** around the birthday (±3 days).
- The credit shows as a banner in the panel and is applied **automatically at checkout** — no code to type. It reduces the item subtotal, never the delivery fee.

**Forgot your birthday?** Nothing happens. No message, no credit, no nagging.

---

## 2. Storage model

| Table                  | Holds                                                                                    |
| :--------------------- | :--------------------------------------------------------------------------------------- |
| `ai_customer_profiles` | device token, optional `user_id`, name, birth day/month/year, age band, state, interests |
| `ai_chat_messages`     | last turns, used to give the model context                                               |
| `ai_customer_messages` | in-app inbox messages (birthday, and future restock/price-drop/win-back)                 |
| `customer_credits`     | birthday credit amount, validity window, redemption                                      |
| `orders`               | `discount_amount_ngn`, `discount_label`, `discount_credit_id`                            |

**Privacy by design**

- The device token is a random 32-character id in `localStorage`. It is not a fingerprint and contains no personal data.
- Birthday is stored as day + month; the year is optional and **never shown to staff**.
- Consent is stored with a timestamp (`marketing_consent_at`).
- All four tables have RLS enabled and **all `anon` / `authenticated` grants revoked**. Only the service role — used inside `/api/assistant` — can read or write them. There is no client-side path to another customer's data.

---

## 3. Model configuration

NEZUKO works **with or without** a model key.

```bash
# Optional. Without it NEZUKO answers from real settings + catalogue and nothing breaks.
NVIDIA_API_KEY=nvapi-...

# Optional overrides — any OpenAI-compatible endpoint works
AI_PROVIDER_BASE_URL=https://integrate.api.nvidia.com/v1
AI_PROVIDER_MODEL=meta/llama-3.3-70b-instruct
```

Defaults: NVIDIA NIM at `https://integrate.api.nvidia.com/v1`, model `meta/llama-3.3-70b-instruct`.
Set `NVIDIA_MODEL=nvidia/llama-3.1-nemotron-70b-instruct` to use Nemotron instead.

**How a reply is produced**

1. Server builds a **truth pack**: store settings, shipping zones, live catalogue matches, the customer's profile, their last 8 turns, and Akira's own FAQ notes (highest priority).
2. The model is instructed to answer in 1–3 short sentences and only quote figures from the truth pack.
3. **Price guard:** every `₦` figure in the model's reply is checked against real prices, fees and credits. One unknown number → the reply is discarded and the deterministic catalogue answer is used instead. A wrong price is the only hallucination that costs money, so it is never shown.
4. Supplier names (`AliExpress`, `CJ`, etc.) are blocked outright.
5. Rate limit: 12 messages per minute per device+IP. Body capped at 12 KB, message at 600 characters.

---

## 4. Admin switches (`nextvo-admin` → Storefront Settings → NEZUKO)

| Column                        | Default    | Effect on the storefront                                            |
| :---------------------------- | :--------- | :------------------------------------------------------------------ |
| `ai_assistant_enabled`        | `true`     | Master switch — hides the bubble and closes the API                 |
| `ai_assistant_name`           | `'NEZUKO'` | Name in the bubble, header and greeting                             |
| `ai_profile_enabled`          | `true`     | Offer the 4-step intro at all                                       |
| `ai_collect_birthday`         | `true`     | Ask for birthday in the intro                                       |
| `ai_birth_year_required`      | `false`    | Require the year (keep this `false`)                                |
| `ai_memory_days`              | `30`       | How long a returning shopper is remembered                          |
| `ai_messages_enabled`         | `true`     | In-app messages (birthday greeting)                                 |
| `ai_messages_channel`         | `'in_app'` | Locked to in-app. No WhatsApp marketing                             |
| `ai_messages_max_per_week`    | `2`        | Non-birthday message cap per customer                               |
| `ai_message_quiet_start_hour` | `20`       | No messages from 8 PM…                                              |
| `ai_message_quiet_end_hour`   | `8`        | …until 8 AM                                                         |
| `ai_birthday_enabled`         | `true`     | Birthday greeting + credit                                          |
| `ai_birthday_discount_ngn`    | `1000`     | Birthday credit amount                                              |
| `ai_birthday_min_order_ngn`   | `10000`    | Minimum order for the credit                                        |
| `ai_birthday_window_days`     | `7`        | Window around the birthday (±3 days)                                |
| `ai_faq_notes`                | `''`       | Your own rules, highest priority, e.g. "No Sundays"                 |
| `ai_monthly_budget_ngn`       | `15000`    | Model spend cap; the assistant falls back to local answers when hit |

Admin order view: show `discount_amount_ngn` / `discount_label` so packers see "Birthday gift".

---

## 5. Limits, stated plainly

- **"Frequent messages" are in-app only.** They only reach someone who opens the site. WhatsApp marketing needs approved templates and separate opt-in; not offered here on purpose.
- **Birthday coverage depends on the customer giving a date.** Expect roughly a third of profile-openers to share it. That is normal.
- **The birthday credit is one per customer per year**, enforced by a unique index on `(profile_id, kind, valid_from)`.
- **Under-18s**: the profile is kept, but no marketing messages are ever generated for them.
- **No model key → no free-form chatting.** NEZUKO still answers delivery, POD, returns, authenticity and stock questions correctly, and still runs onboarding, birthday and credit. Only open-ended conversation is missing.
- **Demo mode**: when Supabase is not configured at all, profiles are held in memory for preview purposes only. Nothing is persisted.

---

## 6. Verification

```bash
npm run lint && npm run typecheck && npm test && npm run build
```

- `tests/unit/ai-assistant.test.ts` — birthday maths, credit window, guard rails, profile sanitising
- `tests/unit/nezuko-answers.test.ts` — real delivery/POD/stock answers, price guard, provider config

---

## 7. "The key is in Vercel but replies are still canned"

Open this URL on the deployment you are testing:

```
https://<your-site>/api/assistant/health
```

It runs a real one-token request to NVIDIA and reports what happened. The API key is never returned — only a 6-character prefix and its length, which is enough to spot a truncated paste or a trailing space.

| `verdict`                                           | Meaning                                         | Fix                                       |
| :-------------------------------------------------- | :---------------------------------------------- | :---------------------------------------- |
| `No API key reached this deployment`                | `NVIDIA_API_KEY` is not in **this** environment | Add it to the right target, then redeploy |
| `Key is present but the request failed (HTTP 401…)` | Key rejected                                    | Regenerate at build.nvidia.com            |
| `… (HTTP 403…)`                                     | Key lacks access to that model                  | Change `AI_PROVIDER_MODEL`                |
| `… (HTTP 404…)`                                     | Model id wrong or retired                       | Use `meta/llama-3.3-70b-instruct`         |
| `… (HTTP 429…)`                                     | Rate limited (NVIDIA free tier is 40 RPM)       | Wait, or move to a paid key               |
| `… (Network error / timed out)`                     | Function could not reach the host               | Check egress/firewall                     |
| `OK — … answered in Nms`                            | Working                                         | —                                         |

**Three things that commonly make a correct key look broken:**

1. **Scope.** A variable set to _Production_ only is absent from _Preview_ deployments. Variables are per-environment.
2. **Redeploy needed.** Vercel injects variables at build time; adding one does not update a running deployment. Redeploy _after_ saving.
3. **Wrong project.** The storefront is the Vercel project `shopora` (aliased `nextvo-shop.vercel.app`).

You can also confirm the live path per message: the chat API returns `"source": "model"` when the model answered, and `"source": "local"` when it fell back to catalogue answers.

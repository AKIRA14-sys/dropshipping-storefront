# NEXTVO — How AI Can Boost Sales (Plain-English Plan)

**Store:** NEXTVO · Owner: Akira · Ring Road / Challenge, Ibadan · WhatsApp: 08079239097
**Business model:** Pay on Delivery (₦1,500 commitment fee in Ibadan / ₦2,000 outside), customer-paid delivery, First-20 promo.
**This document:** no code. What AI should actually do for this business, in what order, and how the "AI algorithm" works under the hood.

---

## 0. The honest starting point

AI does **not** create customers. It **multiplies** whatever the store already does.

| What you have                  | What AI can multiply                                                    |
| :----------------------------- | :---------------------------------------------------------------------- |
| 100 visitors / week            | 1–3% conversion → 3–6% with instant WhatsApp answers                    |
| People who ask questions in DM | 24/7 replies → night-time buyers stop being lost                        |
| Abandoned checkouts            | 5–15% recovered with smart follow-up                                    |
| Ad spend                       | Cheaper cost-per-order through better creative + trimming bad audiences |

So the order of work is always: **get traffic → answer fast → follow up → keep the good buyers → learn what converts.**

For a Nigerian POD store, **the sale happens in WhatsApp, not on the product page.** That single fact decides where AI should be pointed first.

---

## 1. The 10 AI jobs, ranked by money-per-effort

### 🥇 Tier 1 — Do these first (biggest return, cheapest to run)

**1. WhatsApp Sales Agent (24/7)**
The #1 lever. Most NEXTVO buyers want to _talk_ before paying — "Is this real?", "How much to Ibadan?", "Can I pay on delivery?", "Will it spoil?"

An AI agent on WhatsApp that:

- Replies in under 30 seconds, day or night (simple Nigerian English, never robotic)
- Knows the real catalogue: price, stock, delivery fee per state, POD rules, commitment fee, return window
- Sends the product photo + a short real video as proof
- Answers "Is NEXTVO legit?" with Akira's real name, Ring Road location, working hours, and the inspect-before-paying-balance rule
- Collects name, phone, address, then sends the checkout link
- Hands over to a human the moment someone is angry, haggling hard, or asking for a refund

**Why it wins here:** response speed is the single biggest conversion factor in Nigerian social commerce. A reply 4 hours later is a lost sale — the buyer already bought from someone else.

**2. Abandoned checkout recovery**
Most people who reach checkout here won't finish (they get distracted, the network dies, they want to "think about it").
AI writes the follow-up, not a generic blast:

- _"Akira here 👋 your Power Bank is still reserved. Want me to send it to Challenge tomorrow morning? You only pay ₦1,500 now, balance when you hold the box."_

Timing and channel matter more than the words: **WhatsApp first, within 30–60 minutes**, then a second gentle nudge next evening. Email is almost useless here.

**3. Pre-buyer ranking (the "AI algorithm" — explained in §2)**
You can't personally chase 200 people. AI ranks every visitor and every lead 0–100 on how likely they are to pay, so Akira spends his limited time on the top 20.

---

### 🥈 Tier 2 — Add once Tier 1 is running

**4. Product page and advert copywriting**
AI writes and tests PDP copy in simple, trust-building language — benefit first, then the Ibadan delivery promise, POD, commitment fee explained plainly, what's in the box, how to use it. Same AI produces 10 ad variants per product for Facebook/Instagram/TikTok.

**5. Ad performance loop**
AI reads which creative produced the cheapest _delivered order_ (not cheap clicks — cheap orders), kills the losers, and pushes budget to the winners. This lowers cost per order, which is where dropshipping profit actually lives.

**6. Fake-order / fraud filter (protects cash)**
POD attracts fake buyers. AI flags patterns — invalid phone format, invented address, same number ordering 3 times and never paying the commitment fee, delivery city that doesn't match the state. Block or require full payment up front. This directly protects delivery cost and rider time.

**7. Review harvesting (honest only)**
After a confirmed delivery, AI asks the buyer for a photo/voice note review at the right moment. It turns real WhatsApp feedback into the store's review cards — and **never invents reviews**. It also spots an unhappy buyer early, before they blast the store publicly.

---

### 🥉 Tier 3 — Once there is real order history (needs data)

**8. Recommendation engine** — "People who bought this also bought…", "Complete your setup", shown on the PDP and home page (§3).
**9. Demand forecasting** — what will sell next week, in which state, so no dead stock and no "sorry, it finished".
**10. Free Google traffic** — AI-written buying guides ("best power bank for Lagos traffic", "how to spot a fake 20,000mAh power bank") that bring visitors who cost ₦0 in ads.

---

## 2. The AI algorithm — how it actually works

Forget the sci-fi version. It is a **loop with four stages**:

```
   COLLECT  →  SCORE  →  ACT  →  LEARN
      ↑                            │
      └────────── feedback ────────┘
```

### Stage 1 — COLLECT: record what people actually do

Every action becomes one line of data. Nothing clever happens without this, and it must be built **before** any AI.

| Event                        | What it tells you                                  |
| :--------------------------- | :------------------------------------------------- |
| `page_view` / `product_view` | interest, which product, how long                  |
| `variant_selected`           | real intent (size/colour = they imagine owning it) |
| `add_to_cart`                | strong intent                                      |
| `checkout_started`           | very strong intent — money stage                   |
| `whatsapp_clicked`           | they want reassurance before paying                |
| `order_created`              | converted                                          |
| `commitment_paid`            | POD buyer is real                                  |
| `balance_paid` / `delivered` | completed and profitable                           |
| `returned` / `cancelled`     | a loss to learn from                               |

Each row stores: **who** (anonymous ID, customer ID or phone), **what**, **when**, **which product**, **how much**, and **where they came from** (TikTok ad, Instagram, Google, WhatsApp status).

### Stage 2 — SCORE: turn behaviour into a number

For each person, the system builds a small profile of signals:

| Signal              | Meaning                                                      |
| :------------------ | :----------------------------------------------------------- |
| Recency & frequency | visited 3 times in 2 days = hot                              |
| Depth               | viewed 5 products, 4 minutes on one page                     |
| Friction point      | reached checkout, didn't pay                                 |
| Money               | cart value vs your average order                             |
| Location            | Ibadan = trusted POD buyer; far state = higher delivery risk |
| Channel             | TikTok ad visitor behaves differently from a Google searcher |
| Engagement          | replied on WhatsApp = human is there and interested          |
| History             | previous cancelled POD order = penalty                       |

Those are combined into a **Purchase Intent Score, 0–100.**

**How the score is built (the honest version):**

_Phase A — rules + weights (start here)._ With few orders, use a simple weighted formula whose weights you choose by judgment:

```
Intent ≈ 25 × (product views, capped at 4)
       + 20 × (reached checkout)
       + 15 × (added to cart)
       + 10 × (returned to the site)
       + 10 × (replied on WhatsApp)
       + 10 × (Ibadan / Oyo zone)
       + 10 × (cart value relative to average order)
       − 20 × (flagged phone / address)
       − 30 × (previous unpaid POD order)
```

It is dumb on purpose: Akira can look at it and say _"why is this person at 85?"_ and get a real answer. Explainability beats cleverness at this stage.

_Phase B — learned model (once you have ~200–300 real orders)._ You already have the answer for each past person: did they pay or not? So you teach a model — **logistic regression** first, then gradient boosting if it helps — to find which signals actually predicted payment, and with what weight. This is classic supervised learning: give it history, it finds the pattern.

> **Reality check:** with under ~500 orders, a neural network would memorise noise and be unexplainable. A well-built simple model will beat it every time at this scale. Anyone selling you "deep learning" for 50 orders per month is selling you a story.

_Phase C — validation._ Always keep 10% of visitors out of the targeting as a **holdout**. If the top-scoring band doesn't convert meaningfully better than the holdout, the model is broken and must not be trusted with money.

### Stage 3 — ACT: the score decides what happens next

| Score      | Who they are           | What AI does                                                                                                                             |
| :--------- | :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| **80–100** | About to pay           | Instant WhatsApp from the AI agent: _"Want me to reserve it for Ibadan delivery tomorrow?"_ Akira gets a ping — call this one personally |
| **50–79**  | Interested, hesitating | AI answers objections, sends the test video + POD explanation, retarget ad                                                               |
| **20–49**  | Curious                | Nurture: review request if past buyer, bundle offer, add to WhatsApp broadcast list                                                      |
| **0–19**   | Not buying             | Do nothing. Spend no money, send no message                                                                                              |

The AI also decides **what to recommend**, **which channel** (WhatsApp > SMS > email), and **when** (evenings 7–9pm convert best in Nigeria).

### Stage 4 — LEARN: every outcome goes back in

Bought / ignored / replied / refunded — each becomes a label. Weekly, retrain and compare:

| Metric                           | Must improve, or the AI is decoration |
| :------------------------------- | :------------------------------------ |
| Visitor → WhatsApp click rate    |                                       |
| Checkout start → commitment paid |                                       |
| Abandoned cart recovered         |                                       |
| Balance collected on delivery    |                                       |
| **Cost per delivered order**     | the real profit metric                |
| Repeat purchase rate             |                                       |

If a metric doesn't move, switch the feature off. That is why every AI feature must have an ON/OFF switch in `nextvo-admin`, exactly like `pod_enabled` and `first_orders_promo_enabled`.

---

## 3. The recommendation engine (what shows on the storefront)

Three stages, matching how much data you have:

**Stage 1 — Cold start (day one).** Simple ranking: best sellers in the category, high-margin items first, only in-stock products, promo items boosted. No AI needed, just rules.

**Stage 2 — Co-view (after a few hundred sessions).** Track _"people who viewed A also viewed B"_. Build a similarity score between every pair of products. Recommend the top 4 most similar in-stock items. Simple and shockingly effective.

**Stage 3 — Personalised (after real order history).** Blend signals:

```
Recommendation score = 50% similarity to what they're viewing
                     + 20% their category taste
                     + 20% your margin
                     + 10% freshness / new arrivals
```

**Guardrails the engine must never break:** never show out-of-stock items, never show zero-margin items, never show POD-only products to a state you don't deliver to, never push a product with a high return rate. Business rules sit _on top_ of the algorithm, not inside it.

---

## 4. Guardrails — non-negotiable

1. **No fake anything.** No invented customer names, no fake stock counters ("only 2 left!"), no fake countdowns, no generated reviews. NEXTVO's whole advantage is being the honest Ibadan store. One fake review destroys that.
2. **AI never invents prices, fees or delivery promises.** POD availability, ₦1,500 / ₦2,000 commitment fee, free Ibadan delivery during promo, return window — all come from `store_settings`, never from the model's imagination.
3. **AI never handles money decisions alone.** Refunds, waivers, custom discounts → human approval.
4. **Human escalation triggers:** anger, refund request, haggling below floor price, anything medical/safety related.
5. **Customer data is sensitive.** Phone numbers and addresses are personal data under Nigeria's Data Protection Act — store them, don't broadcast them, admin-only access, and tell people what you'll use their number for.
6. **Keep it cheap.** WhatsApp Business API conversation pricing + a small model bill + Supabase free tier. If the monthly AI bill exceeds what it recovers, switch the feature off.
7. **Never let the agent sound like a robot.** Trained on Akira's real replies, short sentences, emojis used sparingly, ₦ not NGN.

---

## 5. What belongs in `nextvo-admin` (with switches)

Matching the pattern already built for POD / promo / reviews:

| Admin page         | What it shows                                                                                                  | Switches                                                                                      |
| :----------------- | :------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------- |
| **AI Control**     | Monthly spend, conversations handled, orders assisted, revenue influenced                                      | `ai_agent_enabled`, `ai_recovery_enabled`, `ai_ranking_enabled`, `ai_recommendations_enabled` |
| **Hot Buyers**     | Live list of leads sorted by Intent Score with reason ("viewed 4×, cart ₦34,000, Ibadan, replied on WhatsApp") | per-lead "send nudge" / "call now"                                                            |
| **WhatsApp Inbox** | Every AI conversation, with the handover flag                                                                  | `ai_auto_reply_hours`, `human_takeover`                                                       |
| **Recovery Queue** | Abandoned checkouts + the exact message AI will send, editable                                                 | `recovery_delay_minutes`, `recovery_max_attempts`                                             |
| **Fraud Flags**    | Orders AI thinks are fake, with the reason                                                                     | `fraud_auto_hold_enabled`                                                                     |
| **Model Health**   | Last retrain date, holdout conversion vs targeted conversion                                                   | `ai_learning_enabled`                                                                         |

Rule: **every AI feature gets an ON/OFF switch, and every switch has a visible effect on the storefront within seconds — same architecture as `store_settings`.**

---

## 6. Realistic 90-day rollout

| Phase       | Days  | Do this                                                                                                                        | Expected effect                                                |
| :---------- | :---- | :----------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------- |
| **Measure** | 1–14  | Record events, get baseline: visitors, WhatsApp clicks, checkout starts, orders, delivered, returned. Build nothing smart yet. | You finally know where money leaks                             |
| **Answer**  | 15–45 | WhatsApp AI agent + abandoned checkout recovery + intent score v1 (rules).                                                     | Faster replies, night-time sales recovered, fewer lost DMs     |
| **Learn**   | 46–90 | Train on ~200 real orders, recommendations on home + PDP, ad-copy loop, fraud filter, demand forecast                          | Cheaper cost per order, bigger basket, fewer wasted deliveries |

**Realistic expectations, not hype:**

- WhatsApp agent: **+15–35% conversion** on people who already messaged you (this is the safest, most reliable gain)
- Cart recovery: **5–15%** of abandoned checkouts back
- Recommendations: **+5–12%** average basket size
- Ad-copy loop: **10–25%** cheaper cost per order
- Everything compounds only if traffic keeps coming — AI is a multiplier, and a multiplier on zero is zero.

**If you only do one thing:** build the WhatsApp agent. In this market it is worth more than every recommendation algorithm combined.

---

## 7. What AI should NOT be used for here

- Writing fake reviews or fake urgency
- Autonomous refunds or price haggling
- Posting to social media unsupervised (brand damage risk)
- Predicting demand before you have 3 months of sales history
- Replacing Akira in a negotiation — the human closes the deal, AI gets the buyer to the door

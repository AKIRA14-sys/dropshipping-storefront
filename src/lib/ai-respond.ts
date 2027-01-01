import "server-only";
import {
  buildSystemPrompt,
  guardReply,
  needsHandoff,
  productToCard,
  rankProductsForProfile,
  searchProducts,
  type AssistantContext,
} from "@/lib/ai-context";
import { naira } from "@/lib/ai-assistant";
import { productCanPreorder, productDisplayPrice, productHasStock, productIsPreorder } from "@/lib/catalog-helpers";
import { matchShippingZone } from "@/lib/shipping";
import { runAssistantModel } from "@/lib/ai-provider";
import { ReplyGate } from "@/lib/ai-stream";
import type { AiChatTurn, AiProductCard, AiProfile } from "@/types/ai-assistant";
import type { Product } from "@/types/product";
import type { StoreSettings } from "@/types/store-settings";

export interface AssistantAnswer {
  reply: string;
  products: AiProductCard[];
  handoff: boolean;
  source: "model" | "local";
}

const NON_NAME = new Set([
  "who",
  "what",
  "you",
  "u",
  "me",
  "hi",
  "hello",
  "hey",
  "ok",
  "okay",
  "yes",
  "no",
  "bot",
  "ai",
  "admin",
  "customer",
  "user",
  "guest",
  "test",
  "there",
  "please",
  "thanks",
  "abeg",
]);

/**
 * The name NEZUKO is allowed to address the shopper by. Nothing is echoed back
 * unless it is a plausible, customer-provided name: this is what turned a
 * "who are you" message into "Zenitsu, I couldn't match that exactly".
 */
function safeAddressee(context: AssistantContext): string {
  const name = sanitizeDisplayName(context.profile?.displayName);
  return name ? name.split(/\s+/)[0] : "";
}

export function sanitizeDisplayName(raw: string | null | undefined): string {
  const value = (raw ?? "")
    .replace(/[^\p{L}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  if (!value) return "";
  const first = value.split(" ")[0].toLowerCase();
  if (NON_NAME.has(first)) return "";
  return value;
}

function greeting(context: AssistantContext): string {
  const name = safeAddressee(context);
  const hello = name ? `Hi ${name} 👋` : "Hi 👋";
  const state = context.profile?.stateRegion;
  const delivery = state ? ` Delivery to ${state} is ${deliveryFeeLine(context, state)}` : "";
  const picks = rankProductsForProfile(context.products, context.profile, 2);
  const pickLine = picks.length
    ? ` Right now people are loving the ${picks[0].name} at ${naira(productDisplayPrice(picks[0]))}.`
    : "";
  return `${hello} I'm ${context.ai.assistantName}, the NEXTVO assistant. I can check prices and delivery, explain Pay on Delivery, or find a product for you.${delivery}${pickLine}`;
}

function deliveryFeeLine(context: AssistantContext, stateRegion: string): string {
  const zone = matchShippingZone(context.zones, stateRegion);
  if (!zone) return "not yet confirmed for your state — Akira will confirm on WhatsApp.";
  const isOyo = stateRegion.trim().toLowerCase() === "oyo";
  if (isOyo && context.settings.firstOrdersPromoEnabled) {
    return `${naira(0)} (free during our First-${context.settings.firstOrdersPromoLimit} orders offer)`;
  }
  const fee = isOyo ? Math.max(context.settings.ibadanDeliveryFeeNgn, zone.fee_ngn) : zone.fee_ngn;
  return naira(fee);
}

function localReply(reply: string): AssistantAnswer {
  return { reply, products: [], handoff: false, source: "local" };
}

function variantOptionValues(product: Product, keyPattern: RegExp): string[] {
  const values = new Set<string>();
  for (const variant of product.variants) {
    for (const [key, value] of Object.entries(variant.options ?? {})) {
      if (keyPattern.test(key)) values.add(String(value));
    }
  }
  return [...values];
}

/**
 * Product-page quick answers straight from the real product record (Parts 2.2,
 * 6, 15). Deterministic: colours, sizes, availability, pre-order and delivery
 * questions about the viewed product are answered from confirmed data — never
 * from model guesses or invented specs.
 */
function productLocalAnswer(context: AssistantContext, message: string): AssistantAnswer | null {
  const productContext = context.productContext;
  if (!productContext) return null;
  const { product, fulfilmentLine } = productContext;
  const text = message
    .toLowerCase()
    .replace(/[^a-z0-9\s?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const colours = variantOptionValues(product, /colou?r/i);
  const sizes = variantOptionValues(product, /size/i);

  if (colours.length && /(colou?rs?)/.test(text) && !/not (a )?colou?r/.test(text)) {
    return localReply(`The ${product.name} comes in ${colours.join(", ")}.`);
  }
  if (sizes.length && /(sizes?|sizing)/.test(text)) {
    return localReply(`The ${product.name} is available in ${sizes.join(", ")} sizes.`);
  }
  if (/pre ?order/.test(text)) {
    return localReply(
      productIsPreorder(product)
        ? `Yes — the ${product.name} is a Pre-Order item. ${fulfilmentLine}`
        : `No — the ${product.name} is not on pre-order. ${fulfilmentLine}`,
    );
  }
  if (
    /(how long.*(deliver|arrive|get)|delivery take|delivery time|when will (it|this|my order))/.test(text)
  ) {
    return localReply(fulfilmentLine);
  }
  if (
    /(is (this|it) (available|in stock)|in stock|availability|available|do you have (it|this))/.test(text)
  ) {
    const available = productIsPreorder(product) ? productCanPreorder(product) : productHasStock(product);
    if (available) {
      const preOrder = productIsPreorder(product);
      const options = product.variants
        .filter((variant) => preOrder || variant.stock_quantity > 0)
        .map((variant) => variant.label ?? Object.values(variant.options ?? {}).join(" / "))
        .filter(Boolean);
      return localReply(
        `Yes — the ${product.name} is available${options.length ? ` (${options.slice(0, 4).join(", ")})` : ""}.`,
      );
    }
    if (productIsPreorder(product)) {
      return localReply(`The ${product.name} pre-order is currently unavailable. ${fulfilmentLine}`);
    }
    return localReply(
      `The ${product.name} is currently out of stock in Nigeria. Ask me and I can suggest similar products.`,
    );
  }
  return null;
}

type Intent =
  | "delivery"
  | "pod"
  | "commitment"
  | "return"
  | "authentic"
  | "video"
  | "track"
  | "greeting"
  | "identity"
  | "thanks"
  | "help"
  | "product";

function detectIntent(message: string): Intent {
  const text = message
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Identity / small talk must be matched before product search, otherwise
  // "who are you" falls through and NEZUKO answers with unrelated products.
  if (
    /(who (are|r) (you|u)|who is this|what (are|r) (you|u)|(are|r) (you|u) (a )?(bot|robot|human|real|ai)|your name|what should i call you|tell me about (yourself|your self)|introduce yourself|na who be you)/.test(
      text,
    )
  )
    return "identity";
  if (/(^(thanks|thank you|thx|tanx)\b|well done|nice one|ok thanks)/.test(text)) return "thanks";
  if (/(what can you do|how can you help|what do you do|help me|i need help)/.test(text)) return "help";

  const text0 = message.toLowerCase();
  // Pay-on-delivery questions must win over the generic "delivery" match.
  if (/(pay on delivery|pay on deliver|pay when|pod\b|on delivery|pay at delivery)/.test(text)) return "pod";
  if (/(commitment|1,?500|2,?000|upfront|deposit)/.test(text0)) return "commitment";
  if (/(^(hi|hello|hey|good (morning|afternoon|evening))\b|how far|hiya)/.test(text)) return "greeting";
  if (/(track|where is my|order status|delivery status)/.test(text)) return "track";
  if (/(deliver|delivery|shipping|how much.*(my area|lagos|abuja|ibadan)|fee to)/.test(text))
    return "delivery";
  if (/(return|refund|faulty|spoilt|broken|warranty)/.test(text)) return "return";
  if (/(original|authentic|fake|real|genuine|legit)/.test(text)) return "authentic";
  if (/(video|see it working|test before)/.test(text)) return "video";
  return "product";
}

function localAnswer(context: AssistantContext, message: string, turns: AiChatTurn[]): AssistantAnswer {
  // Product-page mode first: quick questions about the viewed product get
  // answers straight from its real record before any general intent matching.
  const productAnswer = productLocalAnswer(context, message);
  if (productAnswer) return productAnswer;
  const intent = detectIntent(message);
  const { settings, ai, profile } = context;
  // Only greet by name when the profile name came from onboarding. Never echo a
  // nickname the shopper typed at NEZUKO itself ("who are you" used to come back
  // as "Zenitsu, I couldn't match that exactly"), and never use an obvious
  // non-name as the addressee.
  const name = safeAddressee(context);
  const prefix = name ? `${name}, ` : "";

  if (intent === "greeting") {
    return {
      reply: greeting(context),
      products: rankProductsForProfile(context.products, profile, 2).map(productToCard),
      handoff: false,
      source: "local",
    };
  }

  if (intent === "delivery") {
    const state = profile?.stateRegion;
    if (!state) {
      return {
        reply: "Which state are you in? I'll tell you the exact delivery fee straight away.",
        products: [],
        handoff: false,
        source: "local",
      };
    }
    const zone = matchShippingZone(context.zones, state);
    const isOyo = state.trim().toLowerCase() === "oyo";
    const fee = deliveryFeeLine(context, state);
    const promise =
      isOyo && settings.firstOrdersPromoEnabled
        ? ` It's free right now because you're inside our First-${settings.firstOrdersPromoLimit} orders offer, and ${settings.ibadanSameDayNote}`
        : isOyo
          ? ` ${settings.ibadanSameDayNote}`
          : ` ${settings.outsideIbadanDeliveryNote}`;
    return {
      reply: `${prefix}delivery to ${state}${zone ? ` (${zone.name})` : ""} is ${fee.replace(/\.$/, "")}.${promise}`,
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "pod") {
    if (!settings.podEnabled) {
      return {
        reply: `Pay on Delivery is paused right now, so orders are paid online. You can still chat with ${settings.ownerName} on WhatsApp if you need help.`,
        products: [],
        handoff: true,
        source: "local",
      };
    }
    const state = profile?.stateRegion;
    const coverage = settings.podCoverage === "nationwide" ? "every state in Nigeria" : "Ibadan / Oyo State";
    if (state && settings.podCoverage === "ibadan_only" && state.trim().toLowerCase() !== "oyo") {
      return {
        reply: `${prefix}Pay on Delivery with our own rider is available in ${coverage} only. For ${state} you'd pay online — and delivery still takes ${settings.outsideIbadanDeliveryNote.replace(/^2–3 business days /, "")}`,
        products: [],
        handoff: false,
        source: "local",
      };
    }
    const fee =
      state && state.trim().toLowerCase() !== "oyo"
        ? settings.commitmentFeeOutsideNgn
        : settings.commitmentFeeIbadanNgn;
    return {
      reply: `Yes ✅ Pay on Delivery works in ${coverage}. You pay a ${naira(fee)} commitment fee now to lock the order, then the balance when the rider hands you the box.${settings.inspectBeforeBalanceEnabled ? " You can open and test it before paying the balance." : ""} The commitment fee is part of the total, not extra.`,
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "commitment") {
    return {
      reply: `The commitment fee is ${naira(settings.commitmentFeeIbadanNgn)} inside Ibadan and ${naira(settings.commitmentFeeOutsideNgn)} outside Ibadan. It's deducted from your total — for example a ${naira(24500)} item in Ibadan means ${naira(settings.commitmentFeeIbadanNgn)} now and ${naira(24500 - settings.commitmentFeeIbadanNgn)} to the rider.`,
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "return") {
    const wantsHuman = /(refund|complain|angry|cheat|scam|money back)/.test(message.toLowerCase());
    return {
      reply: wantsHuman
        ? `${settings.returnPolicySummary} I'm passing you to ${settings.ownerName} on WhatsApp now so you get this sorted today.`
        : `${settings.returnPolicySummary}`,
      products: [],
      handoff: wantsHuman,
      source: "local",
    };
  }

  if (intent === "authentic") {
    return {
      reply: `NEXTVO is a real store run by ${settings.ownerName} at ${settings.storeLocation}. Every item is checked before dispatch, and ${settings.inspectBeforeBalanceEnabled ? "on Pay on Delivery you can test it before paying the balance. " : ""}If anything is wrong we replace it within ${settings.returnWindowDaysMin}–${settings.returnWindowDaysMax} days.`,
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "video") {
    return {
      reply: settings.preDispatchVideoEnabled
        ? "Yes — tick “send me a short video of my item working” at checkout and we'll send you a WhatsApp video of your exact item before it leaves."
        : "We don't send item videos at the moment, but you can inspect on delivery before paying the balance.",
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "track") {
    return {
      reply: `Open the Track page and enter your tracking code (it starts with NXV-). If you don't have it, ${settings.ownerName} can find it on WhatsApp with your phone number.`,
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "identity") {
    const name = safeAddressee(context);
    return {
      reply: [
        `I'm ${ai.assistantName} 👋 — the shopping assistant inside NEXTVO, ${settings.ownerName}'s store at ${settings.storeLocation}.`,
        `I'm not ${settings.ownerName} and I'm not a person — I'm here to check prices and stock, explain delivery and Pay on Delivery, and help you find the right item.`,
        name ? `Anything you want me to look up, ${name}?` : "What can I help you find today?",
      ].join(" "),
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "thanks") {
    return {
      reply:
        `You're welcome ${safeAddressee(context) || ""}🙂 If you need anything else — price, delivery fee, or Pay on Delivery — just ask.`.replace(
          "  ",
          " ",
        ),
      products: [],
      handoff: false,
      source: "local",
    };
  }

  if (intent === "help") {
    const state = profile?.stateRegion;
    const pods = settings.podEnabled
      ? `Pay on Delivery works in ${settings.podCoverage === "nationwide" ? "every state" : "Ibadan / Oyo State"}, with a ${naira(settings.commitmentFeeIbadanNgn)} commitment fee inside Ibadan.`
      : "Pay on Delivery is paused right now.";
    return {
      reply: [
        `I can help with four things: finding a product, the delivery fee to your area, how Pay on Delivery works, and returns.`,
        state ? `You told me you're in ${state}, so I already know your delivery fee.` : "",
        pods,
      ]
        .filter(Boolean)
        .join(" "),
      products: rankProductsForProfile(context.products, profile, 2).map(productToCard),
      handoff: false,
      source: "local",
    };
  }

  // Product search (Part 5: 3–6 real recommendations per answer)
  const matches = searchProducts(context.products, message, 6);
  if (matches.length) {
    const best = matches[0];
    const price = productDisplayPrice(best);
    const budgetNote = profile?.budgetBand ? " It fits the budget you told me." : "";
    const lead =
      matches.length > 1
        ? `I found ${matches.length} good options${matches.length >= 6 ? ' — say "show more" for additional matches' : ""}. Starting with ${best.name} at ${naira(price)}${best.compare_at_price_ngn ? ` (was ${naira(best.compare_at_price_ngn)})` : ""}:`
        : `This one is a good match: ${best.name} is ${naira(price)}${best.compare_at_price_ngn ? ` (was ${naira(best.compare_at_price_ngn)})` : ""}, and it's ${productIsPreorder(best) ? "available for pre-order" : "in stock"}.${budgetNote} Want me to add it to your cart?`;
    return {
      reply: `${prefix}${lead}`,
      products: matches.map(productToCard),
      handoff: false,
      source: "local",
    };
  }

  const fallbackPicks = rankProductsForProfile(context.products, profile, 4);
  if (fallbackPicks.length && (profile?.interestCategories.length || profile?.budgetBand)) {
    return {
      reply: `${prefix}I couldn't match that exactly. Based on what you like, these are available to order right now (in stock or for pre-order):`,
      products: fallbackPicks.map(productToCard),
      handoff: false,
      source: "local",
    };
  }

  const lastUser = [...turns].reverse().find((turn) => turn.role === "user");
  const handoff = Boolean(lastUser && /(refund|complaint|manager|discount|cheaper)/i.test(lastUser.content));
  return {
    reply: handoff
      ? `Let me pass you straight to ${settings.ownerName} on WhatsApp so you get a real answer on this one.`
      : `I want to give you the correct answer, so let me pass this to ${settings.ownerName} on WhatsApp — he replies fast during ${settings.workingHours}.`,
    products: fallbackPicks.map(productToCard),
    handoff: true,
    source: "local",
  };
}

export function localOnlyAnswer(
  context: AssistantContext,
  message: string,
  turns: AiChatTurn[],
): AssistantAnswer {
  return localAnswer(context, message, turns);
}

export async function answerAsNezuko(
  context: AssistantContext,
  message: string,
  turns: AiChatTurn[],
  options: {
    requestId?: string;
    /** Receives guarded text as it streams. Only safe sentences are sent. */
    onDelta?: (text: string) => void;
    /** Cancels the model call when the customer leaves. */
    signal?: AbortSignal;
  } = {},
): Promise<AssistantAnswer> {
  const trimmed = message.trim().slice(0, 600);
  const searched = searchProducts(context.products, trimmed, 6);
  const cardSlugs = new Set<string>([
    ...searched.map((product) => product.slug),
    ...rankProductsForProfile(context.products, context.profile, 6).map((product) => product.slug),
  ]);
  if (context.page?.productSlug) cardSlugs.add(context.page.productSlug);

  const local = localAnswer(context, trimmed, turns);

  // Stream only sentences the guard has already accepted. The final guarded
  // reply below stays authoritative.
  const gate = options.onDelta
    ? new ReplyGate((text) => guardReply(text, context).blocked)
    : null;
  const onDelta = options.onDelta && gate
    ? (delta: string) => {
        const safe = gate.push(delta);
        if (safe) options.onDelta?.(safe);
      }
    : undefined;

  const modelReply = await runAssistantModel(
    [
      { role: "system", content: buildSystemPrompt(context, cardSlugs) },
      ...turns.slice(-8).map((turn) => ({ role: turn.role, content: turn.content.slice(0, 800) })),
      { role: "user", content: trimmed },
    ],
    { requestId: options.requestId, onDelta, signal: options.signal },
  );

  if (!modelReply) return local;

  const guarded = guardReply(modelReply, context);
  if (guarded.blocked) {
    // The model quoted a figure that does not exist. Prefer the deterministic
    // answer built from real data over a corrected hallucination.
    return local;
  }

  const cards = (searched.length ? searched : rankProductsForProfile(context.products, context.profile, 4))
    .filter((product) => productHasStock(product))
    .slice(0, 6)
    .map(productToCard);

  return {
    reply: guarded.text,
    products: cards,
    handoff: needsHandoff(guarded.text, [...turns, { role: "user", content: trimmed }]),
    source: "model",
  };
}

export function birthdayGreeting(settings: StoreSettings, profile: AiProfile | null): string {
  const rawName = profile?.displayName?.trim().split(/\s+/)[0];
  const name = rawName && rawName.length <= 24 ? rawName : "friend";
  const credit = naira(settings.aiBirthdayDiscountNgn);
  return `Happy birthday, ${name} 🎂 A little gift from NEXTVO: ${credit} off your next order above ${naira(settings.aiBirthdayMinOrderNgn)}. Want to see something you'd like?`;
}

export type { Product };

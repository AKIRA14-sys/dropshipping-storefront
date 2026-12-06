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
import { productDisplayPrice, productHasStock } from "@/lib/catalog-helpers";
import { matchShippingZone } from "@/lib/shipping";
import { runAssistantModel } from "@/lib/ai-provider";
import type { AiChatTurn, AiProductCard, AiProfile } from "@/types/ai-assistant";
import type { Product } from "@/types/product";
import type { StoreSettings } from "@/types/store-settings";

export interface AssistantAnswer {
  reply: string;
  products: AiProductCard[];
  handoff: boolean;
  source: "model" | "local";
}

function firstName(context: AssistantContext): string {
  const name = context.profile?.displayName?.trim().split(/\s+/)[0];
  return name && name.length <= 24 ? name : "";
}

function greeting(context: AssistantContext): string {
  const name = firstName(context);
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

type Intent =
  "delivery" | "pod" | "commitment" | "return" | "authentic" | "video" | "track" | "greeting" | "product";

function detectIntent(message: string): Intent {
  const text = message.toLowerCase();
  // Pay-on-delivery questions must win over the generic "delivery" match.
  if (/(pay on delivery|pay on deliver|pay when|pod\b|on delivery|pay at delivery)/.test(text)) return "pod";
  if (/(commitment|1,?500|2,?000|upfront|deposit)/.test(text)) return "commitment";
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
  const intent = detectIntent(message);
  const { settings, profile } = context;
  const name = firstName(context);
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

  // Product search
  const matches = searchProducts(context.products, message, 3);
  if (matches.length) {
    const best = matches[0];
    const price = productDisplayPrice(best);
    const budgetNote = profile?.budgetBand ? " It fits the budget you told me." : "";
    return {
      reply: `${prefix}${matches.length > 1 ? "I found a few options." : "This one is a good match:"} ${best.name} is ${naira(price)}${best.compare_at_price_ngn ? ` (was ${naira(best.compare_at_price_ngn)})` : ""}, and it's in stock.${budgetNote} Want me to add it to your cart?`,
      products: matches.map(productToCard),
      handoff: false,
      source: "local",
    };
  }

  const fallbackPicks = rankProductsForProfile(context.products, profile, 3);
  if (fallbackPicks.length && (profile?.interestCategories.length || profile?.budgetBand)) {
    return {
      reply: `${prefix}I couldn't match that exactly. Based on what you like, these are in stock right now:`,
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
): Promise<AssistantAnswer> {
  const trimmed = message.trim().slice(0, 600);
  const searched = searchProducts(context.products, trimmed, 6);
  const cardSlugs = new Set<string>([
    ...searched.map((product) => product.slug),
    ...rankProductsForProfile(context.products, context.profile, 6).map((product) => product.slug),
  ]);
  if (context.page?.productSlug) cardSlugs.add(context.page.productSlug);

  const local = localAnswer(context, trimmed, turns);

  const modelReply = await runAssistantModel([
    { role: "system", content: buildSystemPrompt(context, cardSlugs) },
    ...turns.slice(-8).map((turn) => ({ role: turn.role, content: turn.content.slice(0, 800) })),
    { role: "user", content: trimmed },
  ]);

  if (!modelReply) return local;

  const guarded = guardReply(modelReply, context);
  if (guarded.blocked) {
    // The model quoted a figure that does not exist. Prefer the deterministic
    // answer built from real data over a corrected hallucination.
    return local;
  }

  const cards = (searched.length ? searched : rankProductsForProfile(context.products, context.profile, 3))
    .filter((product) => productHasStock(product))
    .slice(0, 3)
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

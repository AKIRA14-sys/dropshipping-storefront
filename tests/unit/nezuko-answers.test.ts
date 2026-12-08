import { describe, expect, it } from "vitest";
import { getProviderConfig, isAssistantModelConfigured } from "@/lib/ai-provider";
import { guardReply, searchProducts } from "@/lib/ai-context";
import { localOnlyAnswer } from "@/lib/ai-respond";
import { isPlausibleName, sanitizeProfilePatch, settingsFromStore } from "@/lib/ai-profile";
import { DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import type { AiProfile } from "@/types/ai-assistant";
import type { Product } from "@/types/product";
import type { ShippingZone } from "@/types/shipping";

const settings = DEFAULT_STORE_SETTINGS;
const ai = settingsFromStore(settings, null);

const ibadanZone: ShippingZone = {
  id: "zone-oyo",
  slug: "oyo",
  name: "Oyo / Ibadan",
  country_code: "NG",
  states: ["Oyo"],
  is_fallback: false,
  fee_ngn: 1500,
  free_shipping_threshold_ngn: null,
  estimated_days_min: 1,
  estimated_days_max: 2,
  delivery_note: "",
  display_order: 1,
};

const lagosZone: ShippingZone = {
  ...ibadanZone,
  id: "zone-lagos",
  slug: "lagos",
  name: "Lagos",
  states: ["Lagos"],
  fee_ngn: 3500,
  estimated_days_min: 2,
  estimated_days_max: 3,
};

const powerBank = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "power-bank-20000",
  name: "20,000mAh Power Bank",
  description: "",
  brand: null,
  price_ngn: 24500,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: "c1",
  category_slug: "phones-mobile-devices",
  category_name: "Phones & Mobile Devices",
  subcategory_id: null,
  subcategory_slug: null,
  subcategory_name: null,
  image_url: null,
  images: [],
  variants: [],
  attributes: { short_description: "Charges your phone 4 times, has a torch" },
  search_terms: ["power bank", "battery"],
  featured: true,
  is_new_arrival: false,
  stock_quantity: 12,
  created_at: "2026-01-01T00:00:00.000Z",
} as unknown as Product;

const lamp = {
  ...powerBank,
  id: "22222222-2222-4222-8222-222222222222",
  slug: "solar-lamp",
  name: "Solar Rechargeable Lamp",
  price_ngn: 12000,
  search_terms: ["solar", "lamp", "nepa"],
} as unknown as Product;

const profile: AiProfile = {
  id: "profile-1",
  deviceToken: "abcdefghijklmnopqrstuvwx",
  displayName: "Tunde",
  birthDay: null,
  birthMonth: null,
  birthYear: null,
  ageBand: null,
  stateRegion: "Oyo",
  city: "",
  budgetBand: "10k_30k",
  interestCategories: ["phones-mobile-devices"],
  marketingConsent: true,
  onboarded: true,
  lastActiveAt: "2026-01-01T00:00:00.000Z",
};

function context(stateRegion = "Oyo") {
  return {
    settings,
    ai,
    profile: { ...profile, stateRegion },
    zones: [ibadanZone, lagosZone],
    products: [powerBank, lamp],
  };
}

describe("NEZUKO answers from real store data", () => {
  it("quotes the Ibadan delivery promise instead of a generic answer", () => {
    const answer = localOnlyAnswer(context(), "how much is delivery to my area", []);
    expect(answer.reply).toContain("Oyo");
    expect(answer.reply).toMatch(/₦0|free/i);
    expect(answer.handoff).toBe(false);
  });

  it("prioritises Pay on Delivery over the generic delivery intent", () => {
    const answer = localOnlyAnswer(context(), "can i pay on delivery", []);
    expect(answer.reply).toContain("Pay on Delivery");
    expect(answer.reply).toContain("₦1,500");
  });

  it("blocks Pay on Delivery outside Oyo when coverage is Ibadan only", () => {
    const answer = localOnlyAnswer(context("Lagos"), "can i pay on delivery", []);
    expect(answer.reply).toContain("Oyo");
    expect(answer.reply).not.toContain("Yes ✅");
  });

  it("finds a product by keyword and offers it as a card", () => {
    const answer = localOnlyAnswer(context(), "i need a power bank", []);
    expect(answer.products.map((card) => card.slug)).toContain("power-bank-20000");
    expect(answer.reply).toContain("₦24,500");
    expect(answer.handoff).toBe(false);
  });

  it("hands off on a refund request", () => {
    const answer = localOnlyAnswer(context(), "i want a refund", []);
    expect(answer.handoff).toBe(true);
  });

  it("hands off rather than guessing when nothing matches", () => {
    const answer = localOnlyAnswer({ ...context(), products: [] }, "which one is best for nepa light", []);
    expect(answer.handoff).toBe(true);
    expect(answer.reply).toContain("Akira");
  });
});

describe("NEZUKO price guard", () => {
  it("drops a reply that quotes a price the store does not have", () => {
    const guarded = guardReply("That power bank is ₦19,999 today.", context() as never);
    expect(guarded.blocked).toBe(true);
    expect(guarded.text).not.toContain("19,999");
  });

  it("keeps a reply that only quotes real prices and fees", () => {
    const guarded = guardReply("It is ₦24,500 and delivery to Oyo is free.", context() as never);
    expect(guarded.blocked).toBe(false);
  });

  it("blocks supplier names", () => {
    const guarded = guardReply("We order it from AliExpress for you.", context() as never);
    expect(guarded.blocked).toBe(true);
  });
});

describe("NEZUKO product search", () => {
  it("matches on search terms and ignores out-of-stock items", () => {
    expect(searchProducts([powerBank, lamp], "nepa").map((item) => item.slug)).toEqual(["solar-lamp"]);
    const soldOut = { ...lamp, stock_quantity: 0 } as unknown as Product;
    expect(searchProducts([soldOut], "nepa")).toEqual([]);
  });
});

describe("NEZUKO model provider", () => {
  it("is inert without an API key so the site still works", () => {
    delete process.env.NVIDIA_API_KEY;
    delete process.env.AI_PROVIDER_API_KEY;
    expect(isAssistantModelConfigured()).toBe(false);
    expect(getProviderConfig()).toBeNull();
  });

  it("uses NVIDIA NIM defaults when an NVIDIA key is present", () => {
    process.env.NVIDIA_API_KEY = "nvapi-test";
    const config = getProviderConfig();
    expect(config?.baseUrl).toBe("https://integrate.api.nvidia.com/v1");
    // The verified free Nemotron chat model, not the older Llama default.
    expect(config?.model).toBe("nvidia/nemotron-3.5-bolt-e4b");
    delete process.env.NVIDIA_API_KEY;
  });

  it("stays swappable through env vars", () => {
    // AI_PROVIDER_* are the legacy generic overrides; they still steer NVIDIA.
    process.env.NVIDIA_API_KEY = "nvapi-test";
    process.env.AI_PROVIDER_BASE_URL = "https://example.test/v1/";
    process.env.AI_PROVIDER_MODEL = "custom-model";
    const config = getProviderConfig();
    expect(config?.baseUrl).toBe("https://example.test/v1");
    expect(config?.model).toBe("custom-model");
    delete process.env.NVIDIA_API_KEY;
    delete process.env.AI_PROVIDER_BASE_URL;
    delete process.env.AI_PROVIDER_MODEL;
  });
});

describe("NEZUKO identity questions", () => {
  it("answers 'who are u' as itself instead of dumping products", () => {
    const answer = localOnlyAnswer(context(), "Who are u", []);
    expect(answer.reply).toContain("NEZUKO");
    expect(answer.reply).toContain("Akira");
    expect(answer.products).toEqual([]);
    expect(answer.handoff).toBe(false);
  });

  it("recognises the common identity phrasings", () => {
    for (const question of [
      "who are you",
      "what are you",
      "are you a robot",
      "your name?",
      "na who be you",
    ]) {
      const answer = localOnlyAnswer(context(), question, []);
      expect(answer.reply, question).toContain("NEZUKO");
      expect(answer.products, question).toEqual([]);
    }
  });

  it("never echoes a nickname the shopper typed at the assistant", () => {
    // A profile name of "Zenitsu" was previously used as the addressee, which
    // produced "Zenitsu, I couldn't match that exactly" on a "who are u" query.
    const answer = localOnlyAnswer(context(), "hmm what is this", []);
    expect(answer.reply.startsWith("Zenitsu")).toBe(false);
    expect(answer.reply).not.toContain("couldn't match that exactly, ");
  });

  it("answers thanks and capabilities without searching the catalogue", () => {
    expect(localOnlyAnswer(context(), "thanks", []).products).toEqual([]);
    const help = localOnlyAnswer(context(), "what can you do", []);
    expect(help.reply).toContain("delivery");
    expect(help.handoff).toBe(false);
  });
});

describe("NEZUKO display name hygiene", () => {
  it("rejects sentences and generic words saved as a name", () => {
    expect(isPlausibleName("who are u")).toBe(false);
    expect(isPlausibleName("hello")).toBe(false);
    expect(isPlausibleName("hi")).toBe(false);
    expect(isPlausibleName("ok")).toBe(false);
    expect(isPlausibleName("   ")).toBe(false);
    expect(isPlausibleName("this is a very long sentence indeed")).toBe(false);
  });

  it("keeps real Nigerian names", () => {
    expect(isPlausibleName("Tunde")).toBe(true);
    expect(isPlausibleName("Ngozi Okafor")).toBe(true);
    expect(isPlausibleName("Ade-Bello")).toBe(true);
    expect(isPlausibleName("O'Neil")).toBe(true);
  });

  it("strips punctuation when saving a profile name", () => {
    const patch = sanitizeProfilePatch({ displayName: "Tunde!!!" });
    expect(patch.display_name).toBe("Tunde");
  });
});

describe("NEZUKO model diagnostics", () => {
  it("reports a clear reason when no key reached the deployment", async () => {
    for (const name of [
      "NVIDIA_API_KEY",
      "GEMINI_API_KEY",
      "OPENROUTER_API_KEY",
      "GROQ_API_KEY",
      "AI_ENABLE_GROQ",
    ]) {
      delete process.env[name];
    }
    const { probeModel } = await import("@/lib/ai-provider");
    const probe = await probeModel();
    expect(probe.configured).toBe(false);
    expect(probe.reachable).toBe(false);
    // Names the free providers that would enable it.
    expect(probe.reason).toMatch(/free AI provider/i);
  });

  it("never returns the raw key, only a prefix and length", async () => {
    process.env.NVIDIA_API_KEY = "nvapi-secret-do-not-leak-1234567890";
    const { probeModel } = await import("@/lib/ai-provider");
    // Point at a closed port so the probe fails fast without network access.
    process.env.AI_PROVIDER_BASE_URL = "http://127.0.0.1:9/v1";
    const probe = await probeModel();
    expect(probe.configured).toBe(true);
    expect(probe.keyFingerprint).toBe("nvapi-… (35 chars)");
    expect(JSON.stringify(probe)).not.toContain("secret-do-not-leak");
    delete process.env.NVIDIA_API_KEY;
    delete process.env.AI_PROVIDER_BASE_URL;
  });
});

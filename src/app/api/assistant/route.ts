import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import {
  DEVICE_TOKEN_PATTERN,
  deleteProfile,
  ensureBirthdayCredit,
  ensureBirthdayMessage,
  findOrCreateProfile,
  getAiSettingsRaw,
  isAssistantModelConfigured,
  listMessages,
  loadActiveCredit,
  loadRecentTurns,
  markMessageRead,
  saveTurn,
  touchProfile,
  updateProfile,
} from "@/lib/ai-profile-server";
import { sanitizeProfilePatch, settingsFromStore } from "@/lib/ai-profile";
import { birthdayGreeting, answerAsNezuko } from "@/lib/ai-respond";
import { recordInBackground } from "@/lib/ai-stream";
import { productToCard, type AssistantContext } from "@/lib/ai-context";
import { buildProductContext } from "@/lib/ai-product-context";
import { searchCatalog, type CatalogSearchFilters, type CatalogSearchSort } from "@/lib/ai-catalog-search";
import {
  CHECKOUT_EXPLANATION,
  executeCartTool,
  isBlockedCheckoutIntent,
  parseCartIntent,
  type AiCartLine,
  type CartToolAction,
} from "@/lib/ai-cart-tools";
import type { AiProductCard } from "@/types/ai-assistant";
import type { Product } from "@/types/product";
import { isValidBirthday, isValidBirthYear, normalizeNigerianStateText } from "@/lib/ai-assistant-server";
import {
  getActiveShippingZones,
  getSupabaseAdminClient,
  verifyAuthenticatedUser,
} from "@/lib/supabase/server";
import {
  demoActiveCredit,
  demoAddCredit,
  demoAddMessage,
  demoDelete,
  demoFindOrCreate,
  demoHasBirthdayMessage,
  demoMarkRead,
  demoMessages,
  demoRecentTurns,
  demoSaveTurn,
  demoUpdate,
} from "@/lib/ai-demo-store";
import { birthdayCreditWindow } from "@/lib/ai-assistant";
import { getCatalog } from "@/lib/products";
import { getStoreSettings } from "@/lib/store-settings-server";
import type { AiChatTurn, AiProfile } from "@/types/ai-assistant";
import type { ShippingZone } from "@/types/shipping";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 12_000;
const MAX_MESSAGE_CHARS = 600;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 12;

// Per-instance sliding window. Serverless instances are short-lived, so this is
// a cheap abuse brake rather than a hard quota.
const rateBuckets = new Map<string, number[]>();

function rateLimited(key: string): boolean {
  const now = Date.now();
  const bucket = (rateBuckets.get(key) ?? []).filter((stamp) => now - stamp < RATE_LIMIT_WINDOW_MS);
  if (bucket.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(key, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(key, bucket);
  if (rateBuckets.size > 5000) {
    for (const [entry, stamps] of rateBuckets) {
      if (!stamps.length || now - stamps[stamps.length - 1] > RATE_LIMIT_WINDOW_MS) rateBuckets.delete(entry);
    }
  }
  return false;
}

function noStore(json: unknown, status = 200) {
  return NextResponse.json(json, { status, headers: { "Cache-Control": "private, no-store" } });
}

interface AssistantBody {
  action?: unknown;
  deviceToken?: unknown;
  message?: unknown;
  history?: unknown;
  page?: unknown;
  productSlug?: unknown;
  profile?: unknown;
  messageId?: unknown;
  query?: unknown;
  filters?: unknown;
  sort?: unknown;
  pageSize?: unknown;
  excludeIds?: unknown;
  cartItems?: unknown;
}

interface ChatCore {
  reply: string;
  products: AiProductCard[];
  handoff: boolean;
  source: "model" | "local";
  cartAction?: CartToolAction;
}

/** Cart lines come from the real storefront cart; prices are never trusted. */
function parseCartLines(raw: unknown): AiCartLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: AiCartLine[] = [];
  for (const entry of raw.slice(0, 30)) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const productId = typeof record.productId === "string" ? record.productId : "";
    const variantId = typeof record.variantId === "string" ? record.variantId : null;
    const quantity = Number(record.quantity ?? 0);
    if (!productId || !Number.isFinite(quantity) || quantity < 1 || quantity > 99) continue;
    lines.push({ productId, variantId, quantity: Math.floor(quantity) });
  }
  return lines;
}

/**
 * Shared chat flow for both the database and demo handlers (Part 7 server
 * layer): hard-blocks checkout/payment requests, serves validated cart tools
 * that require customer confirmation, and builds real product-page context.
 */
async function runChatCore(args: {
  storeSettings: Awaited<ReturnType<typeof getStoreSettings>>;
  ai: ReturnType<typeof settingsFromStore>;
  profile: AiProfile | null;
  zones: ShippingZone[];
  products: Product[];
  body: AssistantBody;
  message: string;
  history: AiChatTurn[];
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}): Promise<ChatCore> {
  const { storeSettings, ai, profile, zones, products, body, message, history, onDelta, signal } = args;

  // Hard block (Part 7): NEZUKO never checkouts, orders, pays or purchases.
  if (isBlockedCheckoutIntent(message)) {
    return { reply: CHECKOUT_EXPLANATION, products: [], handoff: false, source: "local" };
  }

  const cartItems = parseCartLines(body.cartItems);
  const slug = typeof body.productSlug === "string" ? body.productSlug.slice(0, 120) : "";
  const viewed = slug ? products.find((product) => product.slug === slug) : undefined;
  const productContext = viewed ? buildProductContext(viewed) : undefined;

  const cartRequest = parseCartIntent(message);
  if (cartRequest) {
    if (!cartRequest.productQuery && productContext) cartRequest.productQuery = productContext.product.slug;
    cartRequest.cartItems = cartItems;
    const result = executeCartTool(cartRequest, products, cartItems);
    return {
      reply: result.message,
      products: [],
      handoff: false,
      source: "local",
      ...(result.action ? { cartAction: result.action } : {}),
    };
  }

  const context: AssistantContext = {
    settings: storeSettings,
    ai,
    profile,
    zones,
    products,
    productContext,
    page: {
      path: typeof body.page === "string" ? body.page.slice(0, 200) : "/",
      productSlug: slug || undefined,
    },
  };
  const answer = await answerAsNezuko(context, message, history, {
    requestId: crypto.randomUUID(),
    onDelta,
    signal,
  });
  return {
    reply: answer.reply,
    products: answer.products,
    handoff: answer.handoff,
    source: answer.source,
  };
}

/** Server-side catalogue search (Part 4) with strict input validation. */
function runSearch(products: Product[], body: AssistantBody) {
  const query = typeof body.query === "string" ? body.query.slice(0, 120) : "";
  const raw = (body.filters && typeof body.filters === "object" ? body.filters : {}) as Record<
    string,
    unknown
  >;
  const filters: CatalogSearchFilters = {};
  if (typeof raw.category === "string") filters.category = raw.category.slice(0, 60);
  if (typeof raw.brand === "string") filters.brand = raw.brand.slice(0, 60);
  const min = Number(raw.minPriceNgn);
  if (Number.isFinite(min) && min >= 0) filters.minPriceNgn = min;
  const max = Number(raw.maxPriceNgn);
  if (Number.isFinite(max) && max >= 0) filters.maxPriceNgn = max;
  if (raw.inStock === true) filters.inStock = true;
  if (raw.preOrder === true || raw.preOrder === false) filters.preOrder = raw.preOrder;
  for (const key of ["colours", "sizes"] as const) {
    const values = Array.isArray(raw[key]) ? raw[key] : [];
    const cleaned = values
      .filter((value): value is string => typeof value === "string")
      .slice(0, 6)
      .map((value) => value.slice(0, 40))
      .filter(Boolean);
    if (cleaned.length) filters[key] = cleaned;
  }
  const sort = ["relevance", "price_asc", "price_desc", "newest"].includes(String(body.sort))
    ? (body.sort as CatalogSearchSort)
    : "relevance";
  const page = Math.max(1, Number(body.page) || 1);
  const pageSize = Math.max(1, Math.min(24, Number(body.pageSize) || 6));
  const excludeIds = Array.isArray(body.excludeIds)
    ? body.excludeIds.filter((id): id is string => typeof id === "string").slice(0, 100)
    : [];
  const result = searchCatalog(products, { query, filters, sort, page, pageSize, excludeIds });
  return {
    results: result.hits.map((hit) => ({ ...productToCard(hit.product), matchedTerms: hit.matchedTerms })),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    hasMore: result.hasMore,
  };
}

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) return noStore({ error: "Request is too large." }, 413);

  let body: AssistantBody;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES)
      return noStore({ error: "Request is too large." }, 413);
    body = JSON.parse(raw) as AssistantBody;
  } catch {
    return noStore({ error: "Could not read the request." }, 400);
  }

  const deviceToken = typeof body.deviceToken === "string" ? body.deviceToken.trim() : "";
  if (!DEVICE_TOKEN_PATTERN.test(deviceToken)) return noStore({ error: "Invalid session." }, 400);

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  if (rateLimited(`${ip}:${deviceToken}`)) {
    return noStore({ error: "Too many messages. Please wait a moment or chat on WhatsApp." }, 429);
  }

  const [rawSettings, storeSettings] = await Promise.all([getAiSettingsRaw(), getStoreSettings()]);
  const ai = settingsFromStore(storeSettings, rawSettings);

  const user = await verifyAuthenticatedUser(request);

  if (!ai.enabled) {
    return noStore({
      error: "The assistant is resting right now. Please chat with us on WhatsApp.",
      whatsappNumber: storeSettings.whatsappNumber,
    });
  }

  const action = typeof body.action === "string" ? body.action : "";
  const adminConfigured = Boolean(getSupabaseAdminClient());

  // Without a database (local preview, demo deploy) NEZUKO still answers from
  // real store settings and the catalogue, holding the profile in memory only.
  if (!adminConfigured) {
    return demoHandler(body, action, deviceToken, ai, storeSettings, user?.id ?? null, request);
  }

  const profile = await findOrCreateProfile({ deviceToken, userId: user?.id ?? null });
  if (!profile) return noStore({ error: "The assistant is unavailable right now." }, 503);

  if (action === "bootstrap") {
    const { credit } = await ensureBirthdayCredit(profile, ai);
    await ensureBirthdayMessage(profile, ai, birthdayGreeting(storeSettings, profile));
    return noStore({
      profile: { ...profile, onboarded: profile.onboarded },
      messages: await listMessages(profile.id, 10),
      credit,
      settings: ai,
      modelReady: isAssistantModelConfigured(),
    });
  }

  if (action === "save-profile") {
    const patch = sanitizeProfilePatch(body.profile);
    // Birthday sanity: a valid day/month pair or nothing at all.
    if (patch.birth_day !== undefined || patch.birth_month !== undefined) {
      const day = (patch.birth_day ?? profile.birthDay) as number | null;
      const month = (patch.birth_month ?? profile.birthMonth) as number | null;
      if (!isValidBirthday(day, month)) return noStore({ error: "Please check your birthday date." }, 400);
    }
    if (patch.birth_year !== undefined) {
      const year = patch.birth_year as number | null;
      if (!isValidBirthYear(year)) return noStore({ error: "Please check your birth year." }, 400);
    }
    if (ai.birthYearRequired && !patch.birth_year && !profile.birthYear) {
      return noStore({ error: "Please add your birth year." }, 400);
    }
    if (patch.state_region) {
      patch.state_region = normalizeNigerianStateText(String(patch.state_region));
    }
    const saved = await updateProfile(profile.id, patch);
    if (!saved) return noStore({ error: "Could not save your details." }, 500);
    const updated = await findOrCreateProfile({ deviceToken, userId: user?.id ?? null });
    const { credit } = updated ? await ensureBirthdayCredit(updated, ai) : { credit: null };
    return noStore({ profile: updated, credit });
  }

  if (action === "messages") {
    return noStore({
      messages: await listMessages(profile.id, 20),
      credit: await loadActiveCredit(profile.id),
    });
  }

  if (action === "read-message") {
    const messageId = typeof body.messageId === "string" ? body.messageId : "";
    if (!messageId) return noStore({ error: "Missing message id." }, 400);
    return noStore({ ok: await markMessageRead(profile.id, messageId) });
  }

  if (action === "forget-me") {
    const removed = await deleteProfile(profile.id, deviceToken);
    return noStore({ ok: removed });
  }

  if (action === "search") {
    const [catalog] = await Promise.all([getCatalog()]);
    const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];
    return noStore(runSearch(products, body));
  }

  if (action === "product-context") {
    const catalog = await getCatalog();
    const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];
    const slug = typeof body.productSlug === "string" ? body.productSlug.slice(0, 120) : "";
    const found = products.find((product) => product.slug === slug);
    if (!found) return noStore({ error: "Product not found." }, 404);
    const context = buildProductContext(found);
    return noStore({
      name: found.name,
      quickQuestions: context.quickQuestions,
      fulfilmentLine: context.fulfilmentLine,
      card: context.card,
    });
  }

  if (action !== "chat") return noStore({ error: "Unknown action." }, 400);

  const message = typeof body.message === "string" ? body.message.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  if (!message) return noStore({ error: "Please type a question." }, 400);

  const run = (onDelta: ((text: string) => void) | undefined, signal: AbortSignal | undefined) =>
    runDbChat({ storeSettings, ai, profile, body, message, onDelta, signal });
  if ((body as { stream?: unknown }).stream === true) return streamedChatResponse(request, run);
  return noStore(await run(undefined, request.signal));
}

/** Validates the client's history, keeping only user/assistant turns. */
function sanitizeHistory(raw: unknown[]): AiChatTurn[] {
  return raw
    .filter(
      (turn): turn is AiChatTurn =>
        Boolean(turn) &&
        typeof turn === "object" &&
        ((turn as AiChatTurn).role === "user" || (turn as AiChatTurn).role === "assistant") &&
        typeof (turn as AiChatTurn).content === "string",
    )
    .slice(-8)
    .map((turn) => ({ role: turn.role, content: turn.content.slice(0, MAX_MESSAGE_CHARS) }));
}

/**
 * One chat turn against the database. History, catalogue, shipping zones and
 * birthday credit are loaded concurrently. Turn saves run after the reply, and
 * are skipped when the customer has left.
 */
async function runDbChat(args: {
  storeSettings: Awaited<ReturnType<typeof getStoreSettings>>;
  ai: ReturnType<typeof settingsFromStore>;
  profile: AiProfile;
  body: AssistantBody;
  message: string;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const { storeSettings, ai, profile, body, message, onDelta, signal } = args;
  const historyPromise: Promise<AiChatTurn[]> = Array.isArray(body.history)
    ? Promise.resolve(sanitizeHistory(body.history))
    : loadRecentTurns(profile.id, 8);

  const [catalog, zones, history] = await Promise.all([getCatalog(), getActiveShippingZones(), historyPromise]);
  const creditWork = Promise.all([ensureBirthdayCredit(profile, ai), loadActiveCredit(profile.id)]);
  creditWork.catch(() => undefined);
  const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];

  const core = await runChatCore({ storeSettings, ai, profile, zones, products, body, message, history, onDelta, signal });

  if (!signal?.aborted) {
    recordInBackground(() => saveTurn(profile.id, "user", message));
    recordInBackground(() => saveTurn(profile.id, "assistant", core.reply));
    recordInBackground(() => touchProfile(profile.id));
  }

  const [creditResult, credit] = await creditWork;
  return {
    reply: core.reply,
    products: core.products,
    handoff: core.handoff,
    source: core.source,
    ...(core.cartAction ? { cartAction: core.cartAction } : {}),
    credit: credit ?? creditResult.credit,
    whatsappNumber: storeSettings.whatsappNumber,
  };
}

/**
 * Streams a chat turn as NDJSON: `delta` events while the model writes, then one
 * `done` event carrying the same payload a non-streaming call returns. The
 * `done` reply is authoritative: clients replace streamed text with it.
 * When the customer disconnects, the model call is aborted.
 */
function streamedChatResponse(
  request: Request,
  run: (onDelta: (text: string) => void, signal: AbortSignal) => Promise<Record<string, unknown>>,
): Response {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  request.signal?.addEventListener("abort", () => abort.abort(), { once: true });
  let open = true;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: Record<string, unknown>) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      void (async () => {
        try {
          const payload = await run((text) => send({ type: "delta", text }), abort.signal);
          send({ type: "done", ...payload });
        } catch {
          send({ type: "error", error: "NEZUKO could not reply just now. Please use WhatsApp below." });
        } finally {
          open = false;
          try {
            controller.close();
          } catch {
            // Already closed by a cancelled reader.
          }
        }
      })();
    },
    cancel() {
      open = false;
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

async function demoHandler(
  body: {
    message?: unknown;
    history?: unknown;
    page?: unknown;
    productSlug?: unknown;
    profile?: unknown;
    messageId?: unknown;
    query?: unknown;
    filters?: unknown;
    sort?: unknown;
    pageSize?: unknown;
    excludeIds?: unknown;
    cartItems?: unknown;
  },
  action: string,
  deviceToken: string,
  ai: ReturnType<typeof settingsFromStore>,
  storeSettings: Awaited<ReturnType<typeof getStoreSettings>>,
  userId: string | null,
  request: Request,
) {
  let profile = demoFindOrCreate(deviceToken, userId);

  if (action === "bootstrap" || action === "save-profile") {
    if (action === "save-profile") {
      const saved = demoUpdate(deviceToken, sanitizeProfilePatch(body.profile));
      if (!saved) return noStore({ error: "Could not save your details." }, 400);
      profile = saved;
    }

    let credit = demoActiveCredit(deviceToken) ?? null;
    if (ai.birthdayEnabled && profile.birthDay && profile.birthMonth) {
      const { isBirthdayWindow } = await import("@/lib/ai-assistant");
      if (isBirthdayWindow(profile.birthMonth, profile.birthDay, ai.birthdayWindowDays)) {
        if (!credit) {
          const window = birthdayCreditWindow(profile.birthMonth, profile.birthDay);
          credit = {
            id: `demo-credit-${deviceToken.slice(0, 8)}`,
            kind: "birthday",
            amountNgn: ai.birthdayDiscountNgn,
            minOrderNgn: ai.birthdayMinOrderNgn,
            validFrom: window.validFrom,
            validUntil: window.validUntil,
            redeemed: false,
          };
          demoAddCredit(deviceToken, credit);
        }
        if (ai.messagesEnabled && !demoHasBirthdayMessage(deviceToken)) {
          demoAddMessage(deviceToken, {
            id: `demo-msg-${Date.now()}`,
            kind: "birthday",
            title: "Happy birthday from NEXTVO 🎂",
            body: birthdayGreeting(storeSettings, profile),
            productSlugs: [],
            ctaHref: "/",
            readAt: null,
            createdAt: new Date().toISOString(),
          });
        }
      }
    }

    return noStore({
      profile,
      messages: demoMessages(deviceToken),
      credit,
      settings: ai,
      modelReady: isAssistantModelConfigured(),
    });
  }

  if (action === "messages") {
    return noStore({ messages: demoMessages(deviceToken), credit: demoActiveCredit(deviceToken) });
  }

  if (action === "read-message") {
    const messageId = typeof body.messageId === "string" ? body.messageId : "";
    return noStore({ ok: messageId ? demoMarkRead(deviceToken, messageId) : false });
  }

  if (action === "forget-me") {
    return noStore({ ok: demoDelete(deviceToken) });
  }

  if (action === "search") {
    const catalog = await getCatalog();
    const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];
    return noStore(runSearch(products, body as AssistantBody));
  }

  if (action === "product-context") {
    const catalog = await getCatalog();
    const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];
    const slug = typeof body.productSlug === "string" ? body.productSlug.slice(0, 120) : "";
    const found = products.find((product) => product.slug === slug);
    if (!found) return noStore({ error: "Product not found." }, 404);
    const context = buildProductContext(found);
    return noStore({
      name: found.name,
      quickQuestions: context.quickQuestions,
      fulfilmentLine: context.fulfilmentLine,
      card: context.card,
    });
  }

  if (action !== "chat") return noStore({ error: "Unknown action." }, 400);

  const message = typeof body.message === "string" ? body.message.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  if (!message) return noStore({ error: "Please type a question." }, 400);

  const run = (onDelta: ((text: string) => void) | undefined, signal: AbortSignal | undefined) =>
    runDemoChat({ storeSettings, ai, profile, deviceToken, body, message, onDelta, signal });
  if ((body as { stream?: unknown }).stream === true) return streamedChatResponse(request, run);
  return noStore(await run(undefined, request.signal));
}


async function runDemoChat(args: {
  storeSettings: Awaited<ReturnType<typeof getStoreSettings>>;
  ai: ReturnType<typeof settingsFromStore>;
  profile: AiProfile | null;
  deviceToken: string;
  body: AssistantBody;
  message: string;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const { storeSettings, ai, profile, deviceToken, body, message, onDelta, signal } = args;
  const history = Array.isArray(body.history) ? sanitizeHistory(body.history) : demoRecentTurns(deviceToken);

  const [catalog, zones] = await Promise.all([getCatalog(), getActiveShippingZones()]);
  const products = catalog.state === "ready" || catalog.state === "empty" ? catalog.products : [];

  const core = await runChatCore({
    storeSettings,
    ai,
    profile,
    zones,
    products,
    body,
    message,
    history: history.slice(-8),
    onDelta,
    signal,
  });

  if (!signal?.aborted) {
    demoSaveTurn(deviceToken, "user", message);
    demoSaveTurn(deviceToken, "assistant", core.reply);
  }

  return {
    reply: core.reply,
    products: core.products,
    handoff: core.handoff,
    source: core.source,
    ...(core.cartAction ? { cartAction: core.cartAction } : {}),
    credit: demoActiveCredit(deviceToken),
    whatsappNumber: storeSettings.whatsappNumber,
  };
}

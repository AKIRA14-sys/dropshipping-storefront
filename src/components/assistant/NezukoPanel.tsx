"use client";

import { requestChatStream } from "@/lib/assistant-chat-stream";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Cake, Gift, Mic, Phone, Send, Sparkles, X } from "lucide-react";
import {
  MANUAL_CALL_EVENT,
  ONBOARDED_EVENT,
  VOICE_TURN_EVENT,
} from "@/components/assistant/NezukoInvitationHost";
import { useAuth } from "@/context/AuthContext";
import { useCart } from "@/context/CartContext";
import { verifyProducts } from "@/lib/catalog-browser";
import { naira } from "@/lib/ai-assistant";
import {
  clearAssistantDeviceToken,
  readAssistantDeviceToken,
  readChatHistory,
  readLastSeenMessageId,
  markMessagesSeen,
  saveChatHistory,
} from "@/lib/nezuko-client";
import { formatWhatsAppHref } from "@/lib/store-settings";
import {
  NezukoOnboarding,
  EMPTY_ONBOARDING,
  type OnboardingValues,
} from "@/components/assistant/NezukoOnboarding";
import { NezukoSettings } from "@/components/assistant/NezukoSettings";
import type { AiChatTurn, AiCredit, AiMessage, AiProductCard, AiProfile } from "@/types/ai-assistant";

interface ProductPageInfo {
  name: string;
  quickQuestions: string[];
  fulfilmentLine: string;
}

interface PendingCartAction {
  type: "add" | "remove" | "update";
  productId: string;
  variantId: string | null;
  quantity: number;
  summary: string;
}

interface Props {
  assistantName: string;
  whatsappNumber: string;
  collectBirthday: boolean;
  birthYearRequired: boolean;
  categories: { slug: string; name: string }[];
  onClose: () => void;
}

type Tab = "chat" | "inbox" | "settings";

interface ChatBubble extends AiChatTurn {
  id: string;
  products?: AiProductCard[];
  handoff?: boolean;
}

const QUICK_PROMPTS = [
  "How much is delivery to my area?",
  "Can I pay on delivery?",
  "Is it original?",
  "Send me a video of the item",
  "Return policy",
];

function productUrl(slug: string) {
  return `/products/${slug}`;
}

export function NezukoPanel({
  assistantName,
  whatsappNumber,
  collectBirthday,
  birthYearRequired,
  categories,
  onClose,
}: Props) {
  const pathname = usePathname();
  const { user } = useAuth();
  const { addItem, removeItem, setQuantity, items: cartItems } = useCart();

  const [deviceToken, setDeviceToken] = useState("");
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState<AiProfile | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [credit, setCredit] = useState<AiCredit | null>(null);
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("chat");
  const [editing, setEditing] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [addedSlug, setAddedSlug] = useState("");
  const [productInfo, setProductInfo] = useState<ProductPageInfo | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingCartAction | null>(null);
  const [lastQuery, setLastQuery] = useState("");
  const [liveId, setLiveId] = useState<string | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  // Leaving the page (or closing the panel) cancels any reply still streaming.
  useEffect(() => () => chatAbortRef.current?.abort(), []);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const productSlug = useMemo(() => {
    const match = pathname?.match(/^\/products\/([^/?#]+)/);
    return match?.[1] ?? undefined;
  }, [pathname]);

  const post = useCallback(
    async (payload: Record<string, unknown>) => {
      const token = deviceToken || readAssistantDeviceToken();
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, deviceToken: token }),
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return { ok: response.ok, status: response.status, json };
    },
    [deviceToken],
  );

  // First paint: restore the device id, load the stored profile and messages.
  useEffect(() => {
    const token = readAssistantDeviceToken();
    setDeviceToken(token);
    const history = readChatHistory();
    if (history.length) setBubbles(history.map((turn, index) => ({ ...turn, id: `local-${index}` })));

    void (async () => {
      const { ok, json } = await post({ action: "bootstrap" });
      if (ok && json) {
        setProfile((json.profile as AiProfile) ?? null);
        setMessages((json.messages as AiMessage[]) ?? []);
        setCredit((json.credit as AiCredit) ?? null);
        setModelReady(Boolean(json.modelReady));
        const unread = (json.messages as AiMessage[] | undefined)?.find(
          (message) => !message.readAt && message.id !== readLastSeenMessageId(),
        );
        if (unread) setTab("inbox");
      }
      setReady(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the newest message visible without yanking the view away from someone
  // who has scrolled up to read an older reply.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const distanceFromBottom = body.scrollHeight - body.scrollTop - body.clientHeight;
    if (distanceFromBottom > 120) return;
    body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
  }, [bubbles, tab, editing, sending]);

  // Product-page mode: keep NEZUKO's product context in step with navigation.
  useEffect(() => {
    if (!productSlug || !deviceToken) {
      setProductInfo(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const { ok, json } = await post({ action: "product-context", productSlug });
      if (!cancelled && ok && json && typeof json.name === "string") {
        setProductInfo({
          name: json.name,
          quickQuestions: Array.isArray(json.quickQuestions) ? (json.quickQuestions as string[]) : [],
          fulfilmentLine: typeof json.fulfilmentLine === "string" ? json.fulfilmentLine : "",
        });
      } else if (!cancelled) {
        setProductInfo(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productSlug, deviceToken]);

  useEffect(() => {
    saveChatHistory(bubbles.slice(-24).map(({ role, content }) => ({ role, content })));
  }, [bubbles]);

  const unreadCount = messages.filter((message) => !message.readAt).length;

  async function send(text: string) {
    const clean = text.trim().slice(0, 600);
    if (!clean || sending) return;
    setError("");
    setInput("");
    setSending(true);
    const history: AiChatTurn[] = bubbles.slice(-8).map(({ role, content }) => ({ role, content }));
    setBubbles((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", content: clean }]);

    // "Show more" continues the previous catalogue search without repeating
    // products already shown (Part 5).
    if (/^(show me )?more( options| results| products)?[.!]?$|^show more$/i.test(clean) && lastQuery) {
      const seen = bubbles.flatMap((bubble) => (bubble.products ?? []).map((card) => card.id));
      const { ok, json } = await post({
        action: "search",
        query: lastQuery,
        excludeIds: seen,
        pageSize: 6,
      });
      setSending(false);
      if (!ok || !json) {
        setError("NEZUKO could not load more options just now.");
        return;
      }
      const more = (json.results as (AiProductCard & { matchedTerms?: string[] })[]) ?? [];
      setBubbles((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: more.length
            ? `Here are more options for "${lastQuery}":`
            : `That's everything I found for "${lastQuery}" right now.`,
          products: more.map(({ matchedTerms: _matched, ...card }) => card),
        },
      ]);
      return;
    }

    setLastQuery(clean);
    // Live reply: deltas stream into one bubble. The `done` payload replaces the
    // streamed text, so the final text is always the server's guarded reply.
    const liveId = `a-${Date.now()}`;
    let streamedAny = false;
    const controller = new AbortController();
    chatAbortRef.current?.abort();
    chatAbortRef.current = controller;

    const result = await requestChatStream(
      {
        message: clean,
        history,
        page: pathname ?? "/",
        productSlug,
        deviceToken: deviceToken || readAssistantDeviceToken(),
        cartItems: cartItems.map((line) => ({
          productId: line.product.id,
          variantId: line.variantId ?? null,
          quantity: line.quantity,
        })),
      },
      {
        signal: controller.signal,
        onDelta: (text) => {
          if (!streamedAny) {
            streamedAny = true;
            setLiveId(liveId);
            setBubbles((prev) => [...prev, { id: liveId, role: "assistant", content: text }]);
          } else {
            setBubbles((prev) =>
              prev.map((bubble) => (bubble.id === liveId ? { ...bubble, content: bubble.content + text } : bubble)),
            );
          }
        },
      },
    ).catch(() => null);

    setLiveId(null);
    if (chatAbortRef.current === controller) chatAbortRef.current = null;
    const json = result?.json ?? null;

    if (!result || !result.ok || !json || typeof json.reply !== "string") {
      // Drop any half-written reply so the customer never keeps a partial answer.
      if (streamedAny) setBubbles((prev) => prev.filter((bubble) => bubble.id !== liveId));
      setSending(false);
      setError("NEZUKO could not reply just now. Please use WhatsApp below.");
      return;
    }

    const cartAction = json.cartAction as PendingCartAction | undefined;
    if (cartAction && cartAction.type) {
      setPendingAction({
        type: cartAction.type,
        productId: cartAction.productId,
        variantId: cartAction.variantId ?? null,
        quantity: cartAction.quantity,
        summary: String(json.reply ?? ""),
      });
    } else {
      setPendingAction(null);
    }

    const finalBubble: ChatBubble = {
      id: liveId,
      role: "assistant",
      content: String(json.reply ?? ""),
      products: (json.products as AiProductCard[]) ?? [],
      handoff: Boolean(json.handoff),
    };
    if (streamedAny) {
      setBubbles((prev) => prev.map((bubble) => (bubble.id === liveId ? finalBubble : bubble)));
    } else {
      setBubbles((prev) => [...prev, { ...finalBubble, id: `a-${Date.now()}` }]);
    }
    if (json.credit) setCredit(json.credit as AiCredit);
    setSending(false);
  }

  /** Applies a server-validated cart action to the real storefront cart. */
  async function confirmPendingAction() {
    const action = pendingAction;
    if (!action) return;
    setPendingAction(null);
    if (action.type === "remove") {
      removeItem(action.productId, action.variantId);
      setBubbles((prev) => [
        ...prev,
        { id: `sys-${Date.now()}`, role: "assistant", content: "Done — that item is out of your cart." },
      ]);
      return;
    }
    if (action.type === "update") {
      setQuantity(action.productId, action.quantity, action.variantId);
      setBubbles((prev) => [
        ...prev,
        { id: `sys-${Date.now()}`, role: "assistant", content: `Done — updated to ${action.quantity}.` },
      ]);
      return;
    }
    // add: re-verify against the live catalogue before touching the cart.
    let product: Awaited<ReturnType<typeof verifyProducts>>[number] | undefined;
    try {
      [product] = await verifyProducts([action.productId]);
    } catch {
      product = undefined;
    }
    const variant =
      product?.variants.find((candidate) => candidate.id === action.variantId) ??
      product?.variants[0] ??
      null;
    const added = product ? await addItem(product, action.quantity, variant) : false;
    setBubbles((prev) => [
      ...prev,
      {
        id: `sys-${Date.now()}`,
        role: "assistant",
        content: added
          ? "Added to your cart ✅"
          : "That item just changed — please open the product page to add it.",
      },
    ]);
    if (!added) setError("That item could not be added. Please open the product page.");
  }

  function cancelPendingAction() {
    setPendingAction(null);
    setBubbles((prev) => [
      ...prev,
      { id: `sys-${Date.now()}`, role: "assistant", content: "Okay — I won't change your cart." },
    ]);
  }

  async function saveOnboarding(values: OnboardingValues) {
    setSavingProfile(true);
    const { ok, json } = await post({ action: "save-profile", profile: values });
    setSavingProfile(false);
    if (!ok || !json) {
      setError("Could not save your details. Please try again.");
      return;
    }
    const saved = (json.profile as AiProfile) ?? null;
    setProfile(saved);
    setCredit((json.credit as AiCredit) ?? null);
    setEditing(false);
    // The saved profile is the source of truth for the name — a rejected name is
    // blanked server-side, and the greeting must not use a name we only guessed.
    const name = (saved?.displayName ?? values.displayName).trim();

    setBubbles((prev) => [
      ...prev,
      {
        id: `welcome-${Date.now()}`,
        role: "assistant",
        content: name
          ? `Nice to meet you, ${name} 👋 I'll keep an eye out for things you'll like. Ask me anything about delivery, Pay on Delivery, or what's in stock.`
          : "Nice to meet you 👋 Ask me anything about delivery, Pay on Delivery, or what's in stock.",
      },
    ]);

    // Hand off to the layout-level invitation host, which owns the incoming-call
    // screen and its cooldowns. Only a confirmed save reaches this point, so the
    // invitation can never fire before onboarding genuinely completed.
    //
    // Deliberately not gated on `saved?.onboarded`: the server treats "onboarded"
    // as having a name, a birthday or an interest. A shopper who typed only a
    // name the server rejected would satisfy neither, and would then never be
    // invited at all. A successful save is the real signal.
    window.dispatchEvent(new CustomEvent(ONBOARDED_EVENT, { detail: { displayName: name } }));
  }

  /**
   * Voice turns arrive from the invitation host, which owns the call UI. The
   * panel only mirrors them into the visible thread when it happens to be open,
   * so the transcript and the conversation never disagree.
   */
  useEffect(() => {
    const onTurn = (event: Event) => {
      const detail = (event as CustomEvent<{ role: "user" | "assistant"; content: string }>).detail;
      if (!detail?.content) return;
      setBubbles((prev) => [
        ...prev,
        {
          id: `v-${detail.role}-${Date.now()}`,
          role: detail.role,
          content: detail.content,
        },
      ]);
    };
    window.addEventListener(VOICE_TURN_EVENT, onTurn);
    return () => window.removeEventListener(VOICE_TURN_EVENT, onTurn);
  }, []);

  async function openInbox() {
    setTab("inbox");
    const unseen = messages.filter((message) => !message.readAt);
    if (!unseen.length) return;
    setMessages((prev) =>
      prev.map((message) => ({ ...message, readAt: message.readAt ?? new Date().toISOString() })),
    );
    markMessagesSeen(unseen[0].id);
    await Promise.all(
      unseen.slice(0, 5).map((message) => post({ action: "read-message", messageId: message.id })),
    );
  }

  async function forgetMe() {
    const { ok } = await post({ action: "forget-me" });
    clearAssistantDeviceToken();
    setProfile(null);
    setMessages([]);
    setCredit(null);
    setBubbles([]);
    setDeviceToken(readAssistantDeviceToken());
    if (!ok) setError("Could not clear your data. Please try again.");
  }

  async function addToCart(card: AiProductCard) {
    // Re-verify against the live catalogue: the cart must never take a price
    // from a chat card that could be stale.
    let product: Awaited<ReturnType<typeof verifyProducts>>[number] | undefined;
    try {
      [product] = await verifyProducts([card.id]);
    } catch {
      product = undefined;
    }
    if (!product) {
      setError("That item just changed. Please open the product page.");
      return;
    }
    // A chat card is not a variant picker. Never auto-select the first option;
    // pre-orders may bypass physical stock, never the required variant choice.
    if (product.variants.length > 0) {
      setError("Please choose the options on the product page before adding this item.");
      return;
    }
    const added = await addItem(product, 1, null);
    setAddedSlug(added ? card.slug : "");
    if (!added) setError("That item could not be added. Please open the product page.");
  }

  const showOnboarding = ready && !editing && (!profile || !profile.onboarded);
  const showForm = showOnboarding || editing;

  return (
    <>
      <div className="nezuko-panel" role="dialog" aria-label={`${assistantName} assistant`}>
        <header className="nezuko-head">
          <div className="nezuko-head-main">
            <span className="nezuko-avatar" aria-hidden="true">
              <Sparkles size={18} />
            </span>
            <div>
              <strong>{assistantName}</strong>
              <small>
                NEXTVO assistant
                {modelReady ? "" : " · quick answers"}
              </small>
            </div>
          </div>
          <div className="nezuko-head-actions">
            <button
              type="button"
              className="nezuko-icon-btn nezuko-call-btn"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent(MANUAL_CALL_EVENT, {
                    detail: { displayName: profile?.displayName ?? "" },
                  }),
                );
              }}
              aria-label="Talk to NEZUKO by voice"
              title="Voice chat"
            >
              <Phone size={17} />
            </button>
            <button type="button" className="nezuko-icon-btn" onClick={onClose} aria-label="Close assistant">
              <X size={18} />
            </button>
          </div>
        </header>

        <nav className="nezuko-tabs" aria-label="Assistant sections">
          <button
            type="button"
            className={tab === "chat" ? "is-active" : ""}
            onClick={() => setTab("chat")}
            aria-current={tab === "chat"}
          >
            Chat
          </button>
          <button
            type="button"
            className={tab === "inbox" ? "is-active" : ""}
            onClick={() => void openInbox()}
          >
            Messages
            {unreadCount > 0 && <span className="nezuko-badge">{unreadCount}</span>}
          </button>
          {profile?.onboarded && (
            <button type="button" className="nezuko-link-tab" onClick={() => setEditing(true)}>
              My details
            </button>
          )}
          {profile?.onboarded && (
            <button
              type="button"
              className={tab === "settings" ? "is-active" : ""}
              onClick={() => setTab("settings")}
              aria-current={tab === "settings"}
            >
              Settings
            </button>
          )}
        </nav>

        {credit && (
          <div className="nezuko-credit-banner">
            <Gift size={16} aria-hidden="true" />
            <span>
              <strong>{naira(credit.amountNgn)} off</strong> ready for your next order above{" "}
              {naira(credit.minOrderNgn)} — applied automatically at checkout.
            </span>
          </div>
        )}

        <div className="nezuko-body" ref={bodyRef}>
          {!ready && <p className="nezuko-loading">One moment…</p>}

          {showForm && (
            <NezukoOnboarding
              assistantName={assistantName}
              collectBirthday={collectBirthday}
              birthYearRequired={birthYearRequired}
              categories={categories}
              initial={
                profile
                  ? {
                      ...EMPTY_ONBOARDING,
                      displayName: profile.displayName,
                      birthDay: profile.birthDay,
                      birthMonth: profile.birthMonth,
                      birthYear: profile.birthYear,
                      ageBand: profile.ageBand,
                      stateRegion: profile.stateRegion,
                      budgetBand: profile.budgetBand,
                      interestCategories: profile.interestCategories,
                      marketingConsent: profile.marketingConsent,
                    }
                  : EMPTY_ONBOARDING
              }
              busy={savingProfile}
              onComplete={(values) => void saveOnboarding(values)}
              onSkip={() => void saveOnboarding(EMPTY_ONBOARDING)}
            />
          )}

          {!showForm && tab === "chat" && (
            <>
              {productInfo && (
                <div className="nezuko-product-context">
                  <strong>Ask {assistantName} about this product</strong>
                  <span>{productInfo.name}</span>
                  {productInfo.fulfilmentLine && <small>{productInfo.fulfilmentLine}</small>}
                </div>
              )}
              <div className="nezuko-thread" aria-live="polite">
                {bubbles.length === 0 && (
                  <div className="nezuko-empty">
                    <p>
                      Hi{profile?.displayName ? ` ${profile.displayName}` : ""} 👋 I&apos;m {assistantName}.
                      Ask me anything — delivery fees, Pay on Delivery, or what&apos;s in stock.
                    </p>
                  </div>
                )}
                {bubbles.map((bubble) => (
                  <div key={bubble.id} className={`nezuko-bubble ${bubble.role}`}>
                    <p>{bubble.content}</p>
                    {bubble.products && bubble.products.length > 0 && (
                      <div className="nezuko-products">
                        {bubble.products.map((card) => (
                          <div key={card.slug} className="nezuko-product">
                            {card.imageUrl && (
                              <Image
                                src={card.imageUrl}
                                alt=""
                                width={56}
                                height={56}
                                className="nezuko-product-img"
                                unoptimized
                              />
                            )}
                            <div className="nezuko-product-copy">
                              <Link href={productUrl(card.slug)} onClick={onClose}>
                                {card.name}
                              </Link>
                              <span>{naira(card.priceNgn)}</span>
                            </div>
                            <button type="button" className="nezuko-add" onClick={() => void addToCart(card)}>
                              {addedSlug === card.slug ? "Added" : "Add"}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {bubble.handoff && (
                      <a
                        className="nezuko-whatsapp"
                        href={formatWhatsAppHref(
                          whatsappNumber,
                          "Hello NEXTVO, NEZUKO asked me to continue here.",
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Continue with Akira on WhatsApp
                      </a>
                    )}
                  </div>
                ))}
                {sending && !liveId && (
                  <div className="nezuko-bubble assistant nezuko-typing" aria-label="NEZUKO is typing">
                    <span />
                    <span />
                    <span />
                  </div>
                )}
                <div aria-hidden="true" />
              </div>

              {pendingAction && (
                <div className="nezuko-confirm" role="group" aria-label="Confirm cart change">
                  <button
                    type="button"
                    className="nezuko-confirm-yes"
                    onClick={() => void confirmPendingAction()}
                  >
                    Confirm
                  </button>
                  <button type="button" className="nezuko-confirm-no" onClick={cancelPendingAction}>
                    Cancel
                  </button>
                </div>
              )}

              {bubbles.length < 2 && (
                <div className="nezuko-quick">
                  {(productInfo?.quickQuestions?.length ? productInfo.quickQuestions : QUICK_PROMPTS).map(
                    (prompt) => (
                      <button key={prompt} type="button" onClick={() => void send(prompt)} disabled={sending}>
                        {prompt}
                      </button>
                    ),
                  )}
                </div>
              )}
            </>
          )}

          {!showForm && tab === "inbox" && (
            <div className="nezuko-inbox">
              {messages.length === 0 ? (
                <p className="nezuko-empty-copy">
                  No messages yet. When something arrives that matches what you like, it shows up here.
                </p>
              ) : (
                messages.map((message) => (
                  <article key={message.id} className={`nezuko-message${message.readAt ? "" : " is-unread"}`}>
                    <div className="nezuko-message-head">
                      {message.kind === "birthday" ? <Cake size={15} /> : <Sparkles size={15} />}
                      <strong>{message.title}</strong>
                    </div>
                    <p>{message.body}</p>
                    {message.ctaHref && (
                      <Link href={message.ctaHref} onClick={onClose} className="nezuko-message-cta">
                        See it
                      </Link>
                    )}
                  </article>
                ))
              )}
              <button type="button" className="nezuko-forget" onClick={() => void forgetMe()}>
                Forget me and delete my data
              </button>
            </div>
          )}

          {!showForm && tab === "settings" && <NezukoSettings deviceToken={deviceToken} />}

          {error && <p className="nezuko-error">{error}</p>}
        </div>

        {!showForm && tab === "chat" && (
          <form
            className="nezuko-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send(input);
            }}
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value.slice(0, 600))}
              placeholder={`Ask ${assistantName} anything…`}
              aria-label={`Message ${assistantName}`}
              disabled={sending}
            />
            <button type="submit" disabled={sending || !input.trim()} aria-label="Send message">
              <Send size={17} />
            </button>
            <button
              type="button"
              className="nezuko-icon-btn nezuko-mic-btn"
              aria-label="Ask by voice"
              title="Ask by voice"
              disabled={sending}
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent(MANUAL_CALL_EVENT, {
                    detail: { displayName: profile?.displayName ?? "" },
                  }),
                );
              }}
            >
              <Mic size={17} />
            </button>
          </form>
        )}

        {user && (
          <p className="nezuko-foot">Signed in — your birthday gift follows your account on any phone.</p>
        )}
      </div>
    </>
  );
}

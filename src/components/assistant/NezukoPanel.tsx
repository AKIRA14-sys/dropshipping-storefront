"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Cake, Gift, Phone, Send, Sparkles, X } from "lucide-react";
import { NezukoCall } from "@/components/assistant/NezukoCall";
import { markCallAnswered, shouldOfferCall } from "@/lib/call-session";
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
import type { AiChatTurn, AiCredit, AiMessage, AiProductCard, AiProfile } from "@/types/ai-assistant";

interface Props {
  assistantName: string;
  whatsappNumber: string;
  collectBirthday: boolean;
  birthYearRequired: boolean;
  categories: { slug: string; name: string }[];
  onClose: () => void;
}

type Tab = "chat" | "inbox";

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
  const { addItem } = useCart();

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
  const [callOpen, setCallOpen] = useState(false);
  const [callOffered, setCallOffered] = useState(false);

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

    const { ok, json } = await post({
      action: "chat",
      message: clean,
      history,
      page: pathname ?? "/",
      productSlug,
    });

    if (!ok || !json) {
      setSending(false);
      setError("NEZUKO could not reply just now. Please use WhatsApp below.");
      return;
    }

    setBubbles((prev) => [
      ...prev,
      {
        id: `a-${Date.now()}`,
        role: "assistant",
        content: String(json.reply ?? ""),
        products: (json.products as AiProductCard[]) ?? [],
        handoff: Boolean(json.handoff),
      },
    ]);
    if (json.credit) setCredit(json.credit as AiCredit);
    setSending(false);
  }

  /**
   * Voice-session bridge: sends one message through the same chat endpoint the
   * text UI uses and returns only the reply text. Keeping this separate means
   * the call UI cannot diverge from the chat UI's behaviour or validation.
   */
  const askNezuko = useCallback(
    async (text: string): Promise<string | null> => {
      const clean = text.trim().slice(0, 600);
      if (!clean) return null;
      const history: AiChatTurn[] = bubbles.slice(-8).map(({ role, content }) => ({ role, content }));
      const { ok, json } = await post({
        action: "chat",
        message: clean,
        history,
        page: pathname ?? "/",
        productSlug,
      });
      if (!ok || !json) {
        setError("NEZUKO could not reply just now. Please use WhatsApp below.");
        return null;
      }
      const reply = String(json.reply ?? "");
      setBubbles((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: "user", content: clean },
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: reply,
          products: (json.products as AiProductCard[]) ?? [],
          handoff: Boolean(json.handoff),
        },
      ]);
      if (json.credit) setCredit(json.credit as AiCredit);
      return reply;
    },
    [bubbles, pathname, post, productSlug],
  );

  async function saveOnboarding(values: OnboardingValues) {
    setSavingProfile(true);
    const { ok, json } = await post({ action: "save-profile", profile: values });
    setSavingProfile(false);
    if (!ok || !json) {
      setError("Could not save your details. Please try again.");
      return;
    }
    setProfile((json.profile as AiProfile) ?? null);
    setCredit((json.credit as AiCredit) ?? null);
    setEditing(false);
    const name = values.displayName.trim();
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
  }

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
    const variant = product.variants.length ? product.variants[0] : null;
    const added = await addItem(product, 1, variant);
    setAddedSlug(added ? card.slug : "");
    if (!added) setError("That item could not be added. Please open the product page.");
  }

  // Invite a customer to the voice session once, after we know their name.
  // The cooldown in call-session.ts respects a previous decline.
  useEffect(() => {
    if (callOffered || callOpen) return;
    if (!ready || !profile?.onboarded || !profile.displayName) return;
    setCallOffered(true);
    if (shouldOfferCall()) setCallOpen(true);
  }, [callOffered, callOpen, profile, ready]);

  const showOnboarding = ready && !editing && (!profile || !profile.onboarded);
  const showForm = showOnboarding || editing;

  return (
    <>
      {callOpen && (
        <NezukoCall
          displayName={profile?.displayName ?? null}
          onAsk={askNezuko}
          onClose={() => setCallOpen(false)}
        />
      )}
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
                markCallAnswered();
                setCallOpen(true);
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
                {sending && (
                  <div className="nezuko-bubble assistant nezuko-typing" aria-label="NEZUKO is typing">
                    <span />
                    <span />
                    <span />
                  </div>
                )}
                <div aria-hidden="true" />
              </div>

              {bubbles.length < 2 && (
                <div className="nezuko-quick">
                  {QUICK_PROMPTS.map((prompt) => (
                    <button key={prompt} type="button" onClick={() => void send(prompt)} disabled={sending}>
                      {prompt}
                    </button>
                  ))}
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
          </form>
        )}

        {user && (
          <p className="nezuko-foot">Signed in — your birthday gift follows your account on any phone.</p>
        )}
      </div>
    </>
  );
}

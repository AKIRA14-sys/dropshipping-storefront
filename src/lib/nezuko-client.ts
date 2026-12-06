import type { AiChatTurn } from "@/types/ai-assistant";

const TOKEN_KEY = "storefront.nezuko.device.v1";
const HISTORY_KEY = "storefront.nezuko.history.v1";
const LAST_SEEN_KEY = "storefront.nezuko.seen.v1";
const MAX_HISTORY = 24;

function randomToken(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(32);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

/**
 * Stable anonymous id for this device. It is not a fingerprint and contains no
 * personal data; it exists so NEZUKO can remember a shopper without an account.
 */
export function readAssistantDeviceToken(): string {
  if (typeof window === "undefined") return "";
  try {
    const existing = window.localStorage.getItem(TOKEN_KEY);
    if (existing && /^[A-Za-z0-9_-]{16,80}$/.test(existing)) return existing;
    const created = randomToken();
    window.localStorage.setItem(TOKEN_KEY, created);
    return created;
  } catch {
    return "";
  }
}

export function clearAssistantDeviceToken(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(HISTORY_KEY);
    window.localStorage.removeItem(LAST_SEEN_KEY);
  } catch {
    // storage unavailable — nothing to clear
  }
}

export function readChatHistory(): AiChatTurn[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (turn): turn is AiChatTurn =>
          Boolean(turn) &&
          typeof turn === "object" &&
          ((turn as AiChatTurn).role === "user" || (turn as AiChatTurn).role === "assistant") &&
          typeof (turn as AiChatTurn).content === "string",
      )
      .slice(-MAX_HISTORY);
  } catch {
    return [];
  }
}

export function saveChatHistory(turns: AiChatTurn[]): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(HISTORY_KEY, JSON.stringify(turns.slice(-MAX_HISTORY)));
  } catch {
    // quota or privacy mode — history is optional
  }
}

export function readLastSeenMessageId(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(LAST_SEEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function markMessagesSeen(messageId: string): void {
  if (typeof window === "undefined" || !messageId) return;
  try {
    window.localStorage.setItem(LAST_SEEN_KEY, messageId);
  } catch {
    // ignore
  }
}

export function isIbadanState(stateRegion: string): boolean {
  return stateRegion.trim().toLowerCase() === "oyo";
}

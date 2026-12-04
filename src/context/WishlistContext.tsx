"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@/context/AuthContext";
import { CART_UUID_PATTERN } from "@/lib/cart-utils";
import { verifyProducts } from "@/lib/catalog-browser";
import type { Product } from "@/types/product";

type WishlistVerification = "checking" | "verified" | "unavailable" | "not-configured";

interface WishlistContextValue {
  items: Product[];
  count: number;
  verification: WishlistVerification;
  syncError: boolean;
  removedCount: number;
  toggle: (product: Product) => boolean;
  isSaved: (productId: string) => boolean;
  remove: (productId: string) => void;
  clear: () => void;
}

const WishlistContext = createContext<WishlistContextValue | null>(null);
const GUEST_KEY = "storefront.wishlist.guest.v1";
const USER_KEY_PREFIX = "storefront.wishlist.user.v1.";

function userKey(userId: string) {
  return `${USER_KEY_PREFIX}${userId}`;
}

function readIds(key: string): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) || "[]");
    if (!Array.isArray(value)) throw new Error("Invalid saved wishlist");
    return [
      ...new Set(value.filter((id): id is string => typeof id === "string" && CART_UUID_PATTERN.test(id))),
    ];
  } catch {
    window.localStorage.removeItem(key);
    return [];
  }
}

export function WishlistProvider({ children }: { children: ReactNode }) {
  const { client, user, loading: authLoading, configured } = useAuth();
  const userId = user?.id ?? null;
  const [items, setItems] = useState<Product[]>([]);
  const [ready, setReady] = useState(false);
  const [hydratedFor, setHydratedFor] = useState<string | null | undefined>(undefined);
  const [verification, setVerification] = useState<WishlistVerification>("checking");
  const [syncError, setSyncError] = useState(false);
  const [removedCount, setRemovedCount] = useState(0);
  const syncAllowedFor = useRef<string | null>(null);
  const syncRevisionRef = useRef(0);
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    syncAllowedFor.current = null;
    syncRevisionRef.current += 1;
    setReady(false);
    setItems([]);
    setVerification("checking");
    setSyncError(false);
    setRemovedCount(0);

    async function load() {
      if (!configured || !client) {
        if (!cancelled) {
          setVerification("not-configured");
          setHydratedFor(userId);
          setReady(true);
        }
        return;
      }
      try {
        const localIds = userId ? readIds(userKey(userId)) : readIds(GUEST_KEY);
        const guestIds = userId ? readIds(GUEST_KEY) : [];
        let remoteIds: string[] = [];
        if (userId) {
          const { data, error } = await client
            .from("wishlist_items")
            .select("product_id")
            .eq("user_id", userId);
          if (error) throw error;
          remoteIds = (data ?? []).map((row) => row.product_id as string);
        }
        const allIds = [...new Set([...localIds, ...guestIds, ...remoteIds])];
        const products = await verifyProducts(allIds);
        if (cancelled) return;
        const validIds = new Set(products.map((product) => product.id));
        if (userId) {
          try {
            window.localStorage.setItem(
              userKey(userId),
              JSON.stringify(products.map((product) => product.id)),
            );
            window.localStorage.removeItem(GUEST_KEY);
          } catch {
            setSyncError(true);
          }
          syncAllowedFor.current = userId;
        }
        setItems(products);
        setRemovedCount(allIds.filter((id) => !validIds.has(id)).length);
        setVerification("verified");
        setHydratedFor(userId);
        setReady(true);
      } catch {
        if (!cancelled) {
          setItems([]);
          setVerification("unavailable");
          setSyncError(Boolean(userId));
          setHydratedFor(userId);
          setReady(true);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [authLoading, client, configured, userId]);

  useEffect(() => {
    if (!ready || verification !== "verified" || hydratedFor !== userId || typeof window === "undefined") {
      return;
    }
    const ids = items.map((item) => item.id);
    try {
      window.localStorage.setItem(userId ? userKey(userId) : GUEST_KEY, JSON.stringify(ids));
      if (userId) window.localStorage.removeItem(GUEST_KEY);
    } catch {
      setSyncError(true);
    }
    if (!userId || !client || syncAllowedFor.current !== userId) return;

    const revision = ++syncRevisionRef.current;
    let cancelled = false;

    const runSync = async () => {
      if (cancelled || revision !== syncRevisionRef.current) return;
      const records = ids.map((productId) => ({ user_id: userId, product_id: productId }));
      if (records.length) {
        const { error } = await client
          .from("wishlist_items")
          .upsert(records, { onConflict: "user_id,product_id" });
        if (error) throw error;
      }
      if (revision !== syncRevisionRef.current) return;
      const { data: current, error: readError } = await client
        .from("wishlist_items")
        .select("id,product_id")
        .eq("user_id", userId);
      if (readError) throw readError;
      const active = new Set(ids);
      const removeIds = (current ?? []).filter((row) => !active.has(row.product_id)).map((row) => row.id);
      if (removeIds.length && revision === syncRevisionRef.current) {
        const { error } = await client
          .from("wishlist_items")
          .delete()
          .eq("user_id", userId)
          .in("id", removeIds);
        if (error) throw error;
      }
      if (!cancelled && revision === syncRevisionRef.current) {
        setSyncError(false);
      }
    };

    syncQueueRef.current = syncQueueRef.current
      .catch(() => undefined)
      .then(runSync)
      .catch(() => {
        if (!cancelled && revision === syncRevisionRef.current) {
          setSyncError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [items, ready, verification, hydratedFor, userId, client]);

  const toggle = useCallback(
    (product: Product) => {
      if (verification !== "verified") return false;
      setItems((current) =>
        current.some((item) => item.id === product.id)
          ? current.filter((item) => item.id !== product.id)
          : [...current, product],
      );
      return true;
    },
    [verification],
  );
  const remove = useCallback(
    (productId: string) => setItems((current) => current.filter((item) => item.id !== productId)),
    [],
  );
  const clear = useCallback(() => setItems([]), []);
  const isSaved = useCallback((productId: string) => items.some((item) => item.id === productId), [items]);
  const value = useMemo(
    () => ({
      items,
      count: items.length,
      verification,
      syncError,
      removedCount,
      toggle,
      isSaved,
      remove,
      clear,
    }),
    [items, verification, syncError, removedCount, toggle, isSaved, remove, clear],
  );
  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

export function useWishlist(): WishlistContextValue {
  const context = useContext(WishlistContext);
  if (!context) throw new Error("useWishlist must be used inside WishlistProvider");
  return context;
}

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
import { verifyProducts } from "@/lib/catalog-browser";
import {
  CART_UUID_PATTERN,
  cartRowKey,
  lineAvailableStock,
  linePrice,
  materializeCartLines,
  mergeCartMirrors,
  mergeCartRows,
  parseStoredCartRows,
  rowsFromCartLines,
  type StoredCartRow,
} from "@/lib/cart-utils";
import type { CartLine } from "@/types/cart";
import type { Product, ProductVariant } from "@/types/product";

type CartVerification = "checking" | "verified" | "unavailable" | "not-configured";

interface CartContextValue {
  items: CartLine[];
  itemCount: number;
  currencySubtotals: { currencyCode: string; amount: number }[];
  verification: CartVerification;
  syncError: boolean;
  removedCount: number;
  adjustedCount: number;
  addItem: (product: Product, quantity?: number, selectedVariant?: ProductVariant | null) => Promise<boolean>;
  setQuantity: (productId: string, quantity: number, variantId?: string | null) => void;
  removeItem: (productId: string, variantId?: string | null) => void;
  clearCart: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);
const GUEST_KEY = "storefront.cart.guest.v1";
const USER_KEY_PREFIX = "storefront.cart.user.v1.";

function userKey(userId: string) {
  return `${USER_KEY_PREFIX}${userId}`;
}

function readRows(key: string): StoredCartRow[] {
  const { rows, valid } = parseStoredCartRows(window.localStorage.getItem(key));
  if (!valid) window.localStorage.removeItem(key);
  return rows;
}

export function CartProvider({ children }: { children: ReactNode }) {
  const { client, user, loading: authLoading, configured } = useAuth();
  const userId = user?.id ?? null;
  const [items, setItems] = useState<CartLine[]>([]);
  const [ready, setReady] = useState(false);
  const [hydratedFor, setHydratedFor] = useState<string | null | undefined>(undefined);
  const [verification, setVerification] = useState<CartVerification>("checking");
  const [syncError, setSyncError] = useState(false);
  const [removedCount, setRemovedCount] = useState(0);
  const [adjustedCount, setAdjustedCount] = useState(0);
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
    setAdjustedCount(0);

    async function loadCart() {
      if (!configured || !client) {
        if (!cancelled) {
          setVerification("not-configured");
          setHydratedFor(userId);
          setReady(true);
        }
        return;
      }
      try {
        const ownRows = readRows(userId ? userKey(userId) : GUEST_KEY);
        const guestRows = userId ? readRows(GUEST_KEY) : [];
        let remoteRows: StoredCartRow[] = [];
        if (userId) {
          const { data, error } = await client
            .from("cart_items")
            .select("product_id,variant_id,quantity")
            .eq("user_id", userId);
          if (error) throw error;
          remoteRows = (data ?? [])
            .map((row) => ({
              productId: row.product_id as string,
              variantId: (row.variant_id as string | null) ?? null,
              quantity: Number(row.quantity),
            }))
            .filter(
              (row) =>
                CART_UUID_PATTERN.test(row.productId) &&
                (!row.variantId || CART_UUID_PATTERN.test(row.variantId)) &&
                Number.isInteger(row.quantity) &&
                row.quantity >= 1 &&
                row.quantity <= 20,
            );
        }
        const storedRows = mergeCartRows(mergeCartMirrors(ownRows, remoteRows), guestRows);
        const freshProducts = await verifyProducts([...new Set(storedRows.map((row) => row.productId))]);
        if (cancelled) return;
        const result = materializeCartLines(storedRows, freshProducts);
        if (userId) {
          try {
            window.localStorage.setItem(userKey(userId), JSON.stringify(rowsFromCartLines(result.lines)));
            window.localStorage.removeItem(GUEST_KEY);
          } catch {
            setSyncError(true);
          }
          syncAllowedFor.current = userId;
        }
        setItems(result.lines);
        setRemovedCount(result.removedCount);
        setAdjustedCount(result.adjustedCount);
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
    void loadCart();
    return () => {
      cancelled = true;
    };
  }, [authLoading, client, configured, userId]);

  useEffect(() => {
    if (!ready || verification !== "verified" || hydratedFor !== userId || typeof window === "undefined") {
      return;
    }
    const rows = rowsFromCartLines(items);
    try {
      window.localStorage.setItem(userId ? userKey(userId) : GUEST_KEY, JSON.stringify(rows));
      if (userId) window.localStorage.removeItem(GUEST_KEY);
    } catch {
      setSyncError(true);
    }
    if (!userId || !client || syncAllowedFor.current !== userId) return;

    const revision = ++syncRevisionRef.current;
    let cancelled = false;

    const runSync = async () => {
      if (cancelled || revision !== syncRevisionRef.current) return;
      if (rows.length) {
        const records = rows.map((row) => ({
          user_id: userId,
          product_id: row.productId,
          variant_id: row.variantId,
          variant_key: row.variantId ?? "default",
          quantity: row.quantity,
        }));
        const { error } = await client
          .from("cart_items")
          .upsert(records, { onConflict: "user_id,product_id,variant_key" });
        if (error) throw error;
      }
      if (revision !== syncRevisionRef.current) return;
      const { data: current, error: readError } = await client
        .from("cart_items")
        .select("id,product_id,variant_key")
        .eq("user_id", userId);
      if (readError) throw readError;
      const active = new Set(rows.map(cartRowKey));
      const staleIds = (current ?? [])
        .filter((row) => !active.has(`${row.product_id}:${row.variant_key}`))
        .map((row) => row.id as string);
      if (staleIds.length && revision === syncRevisionRef.current) {
        const { error } = await client.from("cart_items").delete().eq("user_id", userId).in("id", staleIds);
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

  const addItem = useCallback(
    async (product: Product, quantity = 1, selectedVariant: ProductVariant | null = null) => {
      if (!ready || verification !== "verified") return false;
      if (
        product.variants.length > 0 &&
        (!selectedVariant || !product.variants.some((variant) => variant.id === selectedVariant.id))
      ) {
        return false;
      }
      const requestedVariantId = selectedVariant?.id ?? null;
      const desiredQuantity = Math.max(1, Math.min(20, Math.floor(quantity) || 1));
      const proposed = mergeCartRows(rowsFromCartLines(items), [
        { productId: product.id, variantId: requestedVariantId, quantity: desiredQuantity },
      ]);
      try {
        const freshProducts = await verifyProducts([...new Set(proposed.map((row) => row.productId))]);
        const result = materializeCartLines(proposed, freshProducts);
        const added = result.lines.some(
          (line) => line.product.id === product.id && line.variantId === requestedVariantId,
        );
        setItems(result.lines);
        setRemovedCount(result.removedCount);
        setAdjustedCount(result.adjustedCount);
        setSyncError(false);
        return added;
      } catch {
        setSyncError(true);
        return false;
      }
    },
    [items, ready, verification],
  );

  const setQuantity = useCallback((productId: string, quantity: number, variantId: string | null = null) => {
    setItems((current) => {
      if (quantity <= 0) {
        return current.filter((line) => !(line.product.id === productId && line.variantId === variantId));
      }
      return current.map((line) => {
        if (line.product.id !== productId || line.variantId !== variantId) return line;
        const stock = lineAvailableStock(line);
        return { ...line, quantity: Math.min(20, stock, Math.max(1, Math.floor(quantity))) };
      });
    });
  }, []);

  const removeItem = useCallback((productId: string, variantId?: string | null) => {
    setItems((current) =>
      current.filter(
        (line) => line.product.id !== productId || (variantId !== undefined && line.variantId !== variantId),
      ),
    );
  }, []);

  const clearCart = useCallback(() => setItems([]), []);
  const itemCount = items.reduce((sum, line) => sum + line.quantity, 0);

  const currencySubtotals = useMemo(() => {
    if (verification !== "verified") return [];
    return [
      ...items.reduce((totals, line) => {
        const currencyCode = line.product.currency_code.toUpperCase();
        totals.set(currencyCode, (totals.get(currencyCode) ?? 0) + line.quantity * linePrice(line));
        return totals;
      }, new Map<string, number>()),
    ]
      .map(([currencyCode, amount]) => ({ currencyCode, amount }))
      .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode));
  }, [items, verification]);

  const value = useMemo(
    () => ({
      items,
      itemCount,
      currencySubtotals,
      verification,
      syncError,
      removedCount,
      adjustedCount,
      addItem,
      setQuantity,
      removeItem,
      clearCart,
    }),
    [
      items,
      itemCount,
      currencySubtotals,
      verification,
      syncError,
      removedCount,
      adjustedCount,
      addItem,
      setQuantity,
      removeItem,
      clearCart,
    ],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const context = useContext(CartContext);
  if (!context) throw new Error("useCart must be used inside CartProvider");
  return context;
}

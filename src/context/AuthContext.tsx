"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";

interface AuthContextValue {
  client: SupabaseClient | null;
  user: User | null;
  loading: boolean;
  configured: boolean;
  passwordRecoveryActive: boolean;
  clearPasswordRecovery: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function clearLegacyDemoStorage() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem("akira-store-cart-v1");
  window.localStorage.removeItem("akira-store-demo-orders-v1");
  window.sessionStorage.removeItem("akira-store-order-email");
}

function clearSignedOutDeviceData(userId: string | undefined) {
  if (typeof window === "undefined") return;
  if (userId) {
    window.localStorage.removeItem(`storefront.cart.user.v1.${userId}`);
    window.localStorage.removeItem(`storefront.wishlist.user.v1.${userId}`);
  }
  window.localStorage.removeItem("storefront.recently-viewed.v1");
  window.localStorage.removeItem("storefront.recent-searches.v1");
}

function hasRecoveryHashInLocation(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash) return false;
  const params = new URLSearchParams(hash);
  return params.get("type") === "recovery" && Boolean(params.get("access_token"));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const configured = isSupabaseConfigured();
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [passwordRecoveryActive, setPasswordRecoveryActive] = useState(false);

  useEffect(() => {
    clearLegacyDemoStorage();
    if (!configured) {
      setClient(null);
      setUser(null);
      setPasswordRecoveryActive(false);
      setLoading(false);
      return;
    }
    if (hasRecoveryHashInLocation()) {
      setPasswordRecoveryActive(true);
    }
    const supabase = getSupabaseBrowserClient();
    setClient(supabase);
    if (!supabase) {
      setUser(null);
      setLoading(false);
      return;
    }
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        setPasswordRecoveryActive(true);
      } else if (event === "SIGNED_OUT") {
        setPasswordRecoveryActive(false);
      }
      setUser(session?.user ?? null);
      setLoading(false);
    });
    void supabase.auth
      .getSession()
      .then(({ data: sessionData }) => setUser(sessionData.session?.user ?? null))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
    return () => data.subscription.unsubscribe();
  }, [configured]);

  const clearPasswordRecovery = useCallback(() => {
    setPasswordRecoveryActive(false);
  }, []);

  const signOut = useCallback(async () => {
    const signingOutUserId = user?.id;
    if (client) {
      const { error } = await client.auth.signOut();
      if (error) throw error;
    }
    clearSignedOutDeviceData(signingOutUserId);
    setPasswordRecoveryActive(false);
    setUser(null);
  }, [client, user?.id]);

  const value = useMemo(
    () => ({
      client,
      user,
      loading,
      configured,
      passwordRecoveryActive,
      clearPasswordRecovery,
      signOut,
    }),
    [client, user, loading, configured, passwordRecoveryActive, clearPasswordRecovery, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}

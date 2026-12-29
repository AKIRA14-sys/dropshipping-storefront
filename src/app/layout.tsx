import type { Metadata, Viewport } from "next";
import type { CategorySlug } from "@/types/category";
import "@fontsource-variable/dm-sans";
import { AuthProvider } from "@/context/AuthContext";
import { CartProvider } from "@/context/CartContext";
import { WishlistProvider } from "@/context/WishlistContext";
import { SiteHeader } from "@/components/layout/Header";
import { SiteFooter } from "@/components/layout/Footer";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import { WhatsAppFloat } from "@/components/layout/WhatsAppFloat";
import { NezukoWidget } from "@/components/assistant/NezukoWidget";
import { NezukoInvitationHost } from "@/components/assistant/NezukoInvitationHost";
import { CartDrawer } from "@/components/cart/CartDrawer";
import { MotionRuntime } from "@/components/motion/MotionRuntime";
import { canIndexSite, storeDescription, storeName } from "@/config/store";
import { getSiteUrl } from "@/lib/supabase/client";
import { getCategories } from "@/lib/categories";
import { getStoreSettings } from "@/lib/store-settings-server";
import "./storefront.css";
import "./retail-theme.css";
import "../styles/motion.css";
import "../styles/stage1-polish.css";
import "../styles/storefront-calm.css";

const indexingEnabled = canIndexSite();
const baseUrl = getSiteUrl();

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl),
  title: { default: `${storeName} — Ibadan & Nationwide Online Store`, template: `%s | ${storeName}` },
  description: storeDescription,
  applicationName: storeName,
  icons: { icon: "/favicon.svg", apple: "/favicon.svg" },
  manifest: "/manifest.webmanifest",
  verification: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
    ? { google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION }
    : undefined,
  openGraph: {
    type: "website",
    siteName: storeName,
    title: `${storeName} — Ibadan & Nationwide Online Store`,
    description: storeDescription,
  },
  robots: { index: indexingEnabled, follow: indexingEnabled },
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
  // Required for env(safe-area-inset-*) to resolve on notched iPhones; without
  // it every safe-area padding in the CSS silently becomes 0.
  viewportFit: "cover",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const [{ categories }, storeSettings] = await Promise.all([getCategories(), getStoreSettings()]);
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <WishlistProvider>
            <CartProvider>
              <a className="skip-link" href="#main-content">
                Skip to content
              </a>
              <SiteHeader categories={categories} />
              <main id="main-content">{children}</main>
              <SiteFooter settings={storeSettings} />
              <WhatsAppFloat whatsappNumber={storeSettings.whatsappNumber} />
              {/*
                The invitation host is mounted here, at layout level, on purpose.
                It must not live inside NezukoWidget: the widget is only mounted
                while the chat panel is open, so an invitation owned by it never
                fires for a customer who has not opened the chat.
              */}
              {storeSettings.aiAssistantEnabled && (
                <NezukoInvitationHost
                  assistantName={storeSettings.aiAssistantName}
                  whatsappNumber={storeSettings.whatsappNumber}
                />
              )}
              {storeSettings.aiAssistantEnabled && (
                <NezukoWidget
                  assistantName={storeSettings.aiAssistantName}
                  whatsappNumber={storeSettings.whatsappNumber}
                  collectBirthday={storeSettings.aiBirthdayEnabled}
                  birthYearRequired={false}
                  categories={categories.slice(0, 10).map((category) => ({
                    slug: String(category.slug as CategorySlug),
                    name: category.name,
                  }))}
                />
              )}
              <MobileBottomNav />
              <CartDrawer />
              <MotionRuntime />
            </CartProvider>
          </WishlistProvider>
        </AuthProvider>
      </body>
    </html>
  );
}

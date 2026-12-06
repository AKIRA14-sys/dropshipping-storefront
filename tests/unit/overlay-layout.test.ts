import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const retailCss = readFileSync(path.join(root, "src/app/retail-theme.css"), "utf8");
const storefrontCss = readFileSync(path.join(root, "src/app/storefront.css"), "utf8");
const cartDrawer = readFileSync(path.join(root, "src/components/cart/CartDrawer.tsx"), "utf8");
const layout = readFileSync(path.join(root, "src/app/layout.tsx"), "utf8");

/** Extracts the body of a top-level rule (first match only). */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css);
  return match?.[1] ?? "";
}

describe("Shopping bag drawer never paints itself open", () => {
  it("is hidden by visibility and pointer-events, not only by a transform", () => {
    const closed = ruleBody(retailCss, ".mini-cart-drawer");
    expect(closed).toContain("translateX(104%)");
    // The regression: hiding relied purely on the transform, so any rule that
    // neutralised it revealed the drawer on page load.
    expect(closed).toContain("visibility: hidden");
    expect(closed).toContain("pointer-events: none");
  });

  it("becomes visible only through the .is-open state", () => {
    const open = ruleBody(retailCss, ".mini-cart-drawer.is-open");
    expect(open).toContain("visibility: visible");
    expect(open).toContain("translateX(0)");
  });

  it("hides the backdrop without relying on opacity alone", () => {
    const closed = ruleBody(retailCss, ".mini-cart-backdrop");
    expect(closed).toContain("visibility: hidden");
    expect(closed).toContain("pointer-events: none");
  });

  it("never neutralises the drawer transform under reduced motion", () => {
    const reducedMotionBlocks =
      retailCss.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/g) ?? [];
    expect(reducedMotionBlocks.length).toBeGreaterThan(0);
    for (const block of reducedMotionBlocks) {
      // Assert on declarations that affect the drawer, not on its name in a
      // selector list: `transform: none !important` here is what shipped the
      // permanently-open drawer to Reduce Motion users.
      expect(block).not.toMatch(/\.mini-cart-drawer[\s\S]*?transform:\s*none/);
      expect(block).not.toMatch(/\.mini-cart-backdrop[\s\S]*?transform:\s*none/);
    }
  });

  it("starts closed on every mount and never reads an open flag from storage", () => {
    expect(cartDrawer).toMatch(/useState\(false\)/);
    expect(cartDrawer).not.toMatch(/localStorage[\s\S]{0,80}(open|drawer)/i);
    expect(cartDrawer).not.toMatch(/sessionStorage[\s\S]{0,80}(open|drawer)/i);
  });

  it("supports X, backdrop, Escape and browser Back dismissal", () => {
    expect(cartDrawer).toContain('event.key === "Escape"');
    expect(cartDrawer).toContain('"popstate"');
    expect(cartDrawer).toContain("history.pushState");
    expect(cartDrawer).toContain("storefront:close-cart-drawer");
    expect(cartDrawer).toContain("className={`mini-cart-backdrop");
  });

  it("restores body scrolling and the focus target when it closes", () => {
    expect(cartDrawer).toContain('body.style.overflow = "hidden"');
    expect(cartDrawer).toContain("body.style.overflow = prevOverflow");
    expect(cartDrawer).toContain("restoreFocusRef");
  });

  it("sizes to the dynamic viewport instead of a fixed pixel height", () => {
    expect(retailCss).toContain("100dvh");
    expect(retailCss).toMatch(/\.mini-cart-drawer\s*\{[^}]*height:\s*100dvh/);
  });
});

describe("NEZUKO panel is a real, tall chat surface", () => {
  it("declares a height rather than only a max-height cap", () => {
    const panel = ruleBody(retailCss, ".nezuko-panel");
    expect(panel).toContain("height: min(620px");
    expect(panel).toContain("100dvh");
    expect(panel).toContain("max-height");
  });

  it("stacks above the cart drawer and the mobile navigation", () => {
    const panelZ = Number(/z-index:\s*(\d+)/.exec(ruleBody(retailCss, ".nezuko-panel"))?.[1]);
    const launcherZ = Number(/z-index:\s*(\d+)/.exec(ruleBody(retailCss, ".nezuko-launcher"))?.[1]);
    const drawerZ = Number(/z-index:\s*(\d+)/.exec(ruleBody(retailCss, ".mini-cart-drawer"))?.[1]);
    const navZ = Number(
      /z-index:\s*(\d+)/.exec(
        /\.mobile-bottom-nav\s*\{[^}]*?z-index:\s*(\d+)/.exec(storefrontCss)?.[0] ?? "",
      )?.[1],
    );
    expect(panelZ).toBeGreaterThan(drawerZ);
    expect(panelZ).toBeGreaterThan(navZ);
    expect(launcherZ).toBeGreaterThan(navZ);
  });

  it("lets the conversation scroll while the composer stays put", () => {
    const body = ruleBody(retailCss, ".nezuko-body");
    expect(body).toContain("min-height: 0");
    expect(body).toContain("overflow-y: auto");
    expect(ruleBody(retailCss, ".nezuko-composer")).not.toContain("position: absolute");
  });

  it("reserves space for the floating navigation so page CTAs are tappable", () => {
    expect(retailCss).toMatch(/main#main-content\s*\{[^}]*padding-bottom[^}]*safe-area-inset-bottom/);
  });

  it("renders five bottom-nav destinations in five columns", () => {
    const navItems = readFileSync(path.join(root, "src/components/layout/MobileBottomNav.tsx"), "utf8");
    const destinations = (navItems.match(/href: "\//g) ?? []).length;
    const columns = Number(
      /\.mobile-bottom-nav\s*\{[^}]*?grid-template-columns:\s*repeat\((\d+)/.exec(storefrontCss)?.[1],
    );
    expect(destinations).toBe(5);
    expect(columns).toBe(5);
  });
});

describe("Safe areas actually work on notched devices", () => {
  it("enables viewport-fit=cover, without which every env(safe-area-inset-*) is 0", () => {
    expect(layout).toContain('viewportFit: "cover"');
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const motionCss = readFileSync(path.join(root, "src/styles/motion.css"), "utf8");
const polishCss = readFileSync(path.join(root, "src/styles/stage1-polish.css"), "utf8");
const layout = readFileSync(path.join(root, "src/app/layout.tsx"), "utf8");
const motionRuntime = readFileSync(path.join(root, "src/components/motion/MotionRuntime.tsx"), "utf8");
const addToCart = readFileSync(path.join(root, "src/components/products/AddToCartButton.tsx"), "utf8");
const productGrid = readFileSync(path.join(root, "src/components/products/ProductGrid.tsx"), "utf8");
const homePage = readFileSync(path.join(root, "src/app/page.tsx"), "utf8");
const gallery = readFileSync(path.join(root, "src/components/products/ProductGallery.tsx"), "utf8");

/** Top-level @keyframes bodies only. */
function keyframeBodies(css: string): Map<string, string> {
  const bodies = new Map<string, string>();
  const re = /@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) bodies.set(match[1], match[2]);
  return bodies;
}

describe("motion system stays CSS-transform/opacity only", () => {
  it("has no WebGL, Three.js, canvas or animation-library traces", () => {
    // Strip comments first: naming a forbidden library in a "do not use"
    // comment is fine; importing or styling with one is not.
    const code = motionCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const banned = /three|webgl|canvas|gsap|framer|lottie|@react-spring|scroll-timeline/i;
    expect(code).not.toMatch(banned);
    expect(motionRuntime).not.toMatch(/from\s+"three"|gsap|framer-motion/i);
  });

  it("animates only transform and opacity inside every nx- keyframe", () => {
    const bodies = keyframeBodies(motionCss);
    expect(bodies.size).toBeGreaterThan(8);
    for (const [name, body] of bodies) {
      const props = [...body.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:/g)].map((m) => m[1]);
      for (const prop of props) {
        expect(
          ["transform", "opacity", "offset", "animation-timing-function"].includes(prop),
          `@keyframes ${name} animates '${prop}' — only transform/opacity allowed`,
        ).toBe(true);
      }
    }
  });

  it("gates every animation behind prefers-reduced-motion: no-preference", () => {
    // Strip the no-preference blocks; anything left that calls an nx- animation
    // would play for reduced-motion users.
    const stripped = motionCss.replace(
      /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g,
      "",
    );
    expect(stripped).not.toMatch(/animation:\s*nx-/);
    expect(stripped).not.toMatch(/animation:\s*var\(--motion/);
  });

  it("floats only featured surfaces, never ordinary catalogue grids", () => {
    // The float loop is reachable only through the .float-products marker class.
    expect(motionCss).toMatch(
      /\.float-products\.is-motion-inview \.product-image-link \{[^}]*nx-float-drift/,
    );
    expect(motionCss).not.toMatch(/\.catalogue[^{]*\{[^}]*nx-float/);
    // ProductGrid floats only when explicitly asked.
    expect(productGrid).toContain("floatProducts = false");
    // Only the New-arrival rail opts in on the homepage.
    const floatUses = homePage.match(/floatProducts/g) ?? [];
    expect(floatUses.length).toBe(1);
  });

  it("pauses floats off-screen through the MotionRuntime gate", () => {
    expect(motionCss).toContain(".is-motion-inview");
    expect(motionRuntime).toContain("IntersectionObserver");
    expect(motionRuntime).toContain("is-motion-inview");
  });

  it("respects prefers-reduced-motion in the JS runtime too", () => {
    expect(motionRuntime).toContain("prefers-reduced-motion: reduce");
    // Bump + fly must bail out for reduced-motion users.
    const onItemAdded = /function onItemAdded[\s\S]{0,400}/.exec(motionRuntime)?.[0] ?? "";
    expect(onItemAdded).toContain("prefersReducedMotion()");
  });
});

describe("add-to-cart feedback never touches cart logic", () => {
  it("dispatches the feedback event only after the cart operation succeeded", () => {
    const dispatchIndex = addToCart.indexOf("storefront:cart-item-added");
    const successIndex = addToCart.indexOf("if (success) {");
    expect(dispatchIndex).toBeGreaterThan(successIndex);
    expect(successIndex).toBeGreaterThan(0);
  });

  it("keeps the drawer's event payload fields intact", () => {
    for (const field of ["productName:", "variantLabel:", "quantity:", "imageUrl:"]) {
      expect(addToCart).toContain(field);
    }
  });

  it("blocks duplicate submissions while one is pending", () => {
    expect(addToCart).toContain("const disabled = pending");
    expect(addToCart).toContain("if (disabled) return;");
  });

  it("feeds the flying thumbnail from an origin rect", () => {
    expect(addToCart).toContain("originRect");
    expect(motionRuntime).toContain("cart-fly-img");
  });
});

describe("gallery crossfade + colour switching stay data-driven", () => {
  it("crossfades through the is-leaving layer", () => {
    expect(gallery).toContain("is-leaving");
    expect(gallery).toContain("matchColourImage");
  });

  it("only switches images through the genuine matcher", () => {
    // No CSS filters, no invented URLs: the matcher decides or nothing happens.
    expect(gallery).not.toMatch(/filter\s*:/);
    expect(gallery).toContain("if (match !== null)");
  });
});

describe("styling layers load in the right order", () => {
  it("imports motion + polish after the two theme files in the root layout", () => {
    const storefront = layout.indexOf('import "./storefront.css"');
    const retail = layout.indexOf('import "./retail-theme.css"');
    const motion = layout.indexOf('import "../styles/motion.css"');
    const polish = layout.indexOf('import "../styles/stage1-polish.css"');
    expect(storefront).toBeGreaterThanOrEqual(0);
    expect(retail).toBeGreaterThan(storefront);
    expect(motion).toBeGreaterThan(retail);
    expect(polish).toBeGreaterThan(motion);
  });

  it("keeps keyframes out of the polish layer", () => {
    expect(polishCss).not.toContain("@keyframes");
    expect(polishCss).not.toMatch(/animation:/);
  });
});

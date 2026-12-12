# NEXTVO Design System — Stage 1 Consolidation

This document is the single source of truth for the storefront visual language
(`src/app/storefront.css` → `src/app/retail-theme.css` → `src/styles/motion.css`).
It consolidates the tokens the app already ships; it does **not** rebrand the
store. Brand colour, fonts and product data stay exactly as the owner set them
(`.env.example`: "Confirmed storefront brand; change only if the owner later
rebrands"). New styling must reuse these tokens instead of inventing new ones.

Design guidance applied from the installed skills in `.agents/skills/`:
UI/UX Pro Max (accessibility → touch targets → performance → style order,
mobile-first ecommerce patterns), Anthropic Frontend Design (one bold move per
page, no generic AI-template decoration), Taste (motion budget, reduced-motion
end states, photographs lead, no shader effects — shops are "places", so
product photography stays flat-lit and honest).

---

## 1. Colour

Existing retail tokens (keep, do not replace):

| Token                     | Value                 | Use                                  |
| ------------------------- | --------------------- | ------------------------------------ |
| `--ink` / `--app-text`    | `#0f172a`             | Primary text                         |
| `--app-muted` / `--muted` | `#5b677a` / `#64748b` | Secondary text (≥14px only)          |
| `--line` / `--app-line`   | `#e2e8f0`             | Borders, dividers                    |
| `--app-bg` / `--paper`    | `#f6f8fb`             | Page ground                          |
| `--app-card` / `--white`  | `#ffffff`             | Cards, panels                        |
| `--retail-accent`         | `#2563eb`             | Primary action, active states, links |
| `--retail-accent-dark`    | `#1d4ed8`             | Hover/press of accent                |
| `--retail-deal`           | `#e11d48`             | Sale/price-drop badges only          |
| `--retail-deal-soft`      | `#fff1f2`             | Sale badge ground                    |
| `--retail-emerald`        | `#059669`             | In-stock / success signals           |
| `--retail-emerald-soft`   | `#ecfdf5`             | Success ground                       |

Rules:

- Contrast: text on accent is `#ffffff` on `#2563eb` (4.5:1 ✓). Muted text never
  below 14px and never below `#5b677a` on white (5.0:1 ✓).
- Colour is never the only signal — pair with text/icon (stock, sale, errors).
- No new gradients. The existing `--app-gradient` stays where it already is; do
  not add more. No glassmorphism beyond the one navigation backdrop-blur that
  already ships. No neumorphism. No CSS colour filters on product photos.

## 2. Typography

Family: **DM Sans Variable** (`@fontsource-variable/dm-sans`) everywhere.

| Role              | Size (mobile → desktop) | Weight | Tracking           |
| ----------------- | ----------------------- | ------ | ------------------ |
| Hero h1           | 28px → 40px             | 750    | -0.03em            |
| Section h2        | 20px → 26px             | 700    | -0.025em           |
| Card/product name | 14px → 15px             | 600    | -0.01em            |
| Price             | 16px → 18px             | 750    | -0.01em            |
| Body              | 15px → 16px             | 400    | 0                  |
| Small/meta        | 12px                    | 500    | 0.01em             |
| Eyebrow/kicker    | 11px → 12px             | 700    | 0.08em (uppercase) |

Rules: nothing customer-facing below 11px; readable body ≥15px; measure ≤ 66ch;
sale price always visually dominant over compare-at; no ALL-CAPS sentences
(eyebrows only).

## 3. Spacing & layout

- 4px base grid. Gaps: 8 / 12 / 16 / 20 / 24 / 32 / 40 / 48.
- Section rhythm: `--motion-section-gap` 48px mobile, 72px desktop (48px+ per
  design-skill guidance for showcase pages).
- Page gutter: 16px @ ≤420px, 20px mobile, 28px tablet, 32px desktop
  (matches existing `.section-wrap`).
- Touch targets: ≥44px (iOS) / 48px (Android) tall for every actionable control
  (buttons already `min-height: 48px`; icon buttons ≥40px visual with ≥48px hit
  area where space allows). ≥8px between adjacent targets.

## 4. Radii & depth

| Token           | Value | Use                               |
| --------------- | ----- | --------------------------------- |
| `--radius-xs`   | 6px   | Chips, tags                       |
| `--radius-sm`   | 12px  | Inputs, small buttons             |
| `--radius-md`   | 16px  | Cards, thumbnails                 |
| `--radius-lg`   | 22px  | Hero panels, feature blocks       |
| `--radius-full` | 999px | Pills, badges, round icon buttons |

Shadows: `--retail-shadow-sm` (cards at rest), `--retail-shadow-md` (hovered
cards, floating featured tiles), `0 22px 48px rgba(15,23,42,.14)` (floating
product depth). One shadow level change per interaction — never stack more.

## 5. Buttons

Base `.button` (existing): 48px min height, 13–14px/650, 20–22px horizontal
padding, radius 12px (pills use `radius-full`).

| Variant           | Class                                 | Ground      | Text    |
| ----------------- | ------------------------------------- | ----------- | ------- |
| Primary           | `.button-dark` → accent dark on hover | `--ink`     | white   |
| Accent CTA        | `.retail-cta-primary`                 | `--ink`     | white   |
| Secondary         | `.button-outline`                     | transparent | `--ink` |
| Shop Now (motion) | `.shop-now-cta`                       | accent      | white   |

Shared CTA motion (`.shop-now-cta` / `.retail-promo-cta`):

- Entrance: fade + 12px rise, 520ms `--ease-out`, 60ms after its headline.
- Hover (pointer devices only): arrow translates +4px, ground darkens — 150ms in,
  120ms out.
- Press (touch): scale 0.97 over 90ms, arrow +2px.
- Focus-visible: 2px accent ring, 3px offset.
- Navigation is never delayed for the animation.

## 6. Product cards

- Ordinary catalogue cards: **clean and static** apart from hover/press.
  Image swap on hover stays (0.4s crossfade already shipping), zoom ≤ 1.03.
- Featured / new-arrival / hero / promo tiles only may use
  `.float-products` (see §8): gentle drift + tilt + layered shadow.
- Image container aspect is stable (`aspect-ratio` already set) — zero layout
  shift when images load; `loading="lazy"` + `decoding="async"` below the fold.
- Badges: sale = `--retail-deal`; new = accent; out-of-stock = ink at 70%.
  Max 2 badges per card.

## 7. Breakpoints (existing — do not add new ones)

`420px` small phones · `640px` mobile (NEZUKO sheet) · `760px` primary mobile
ceiling · `900/960/1024px` tablet · `1200px+` desktop. Mobile-first: every new
rule is written for the narrow case first and widened inside these media queries.

## 8. Motion system (`src/styles/motion.css`)

Timing tokens (from the Taste motion reference, tuned for mid-range Android):

| Token                 | Value  | Use                             |
| --------------------- | ------ | ------------------------------- |
| `--motion-press`      | 90ms   | Tap feedback                    |
| `--motion-fast`       | 150ms  | Hover in                        |
| `--motion-out`        | 120ms  | Hover/exit out                  |
| `--motion-panel`      | 200ms  | Drawers, popovers               |
| `--motion-reveal`     | 420ms  | Section entrance (ScrollReveal) |
| `--motion-entrance`   | 520ms  | Headline/CTA entrance           |
| `--motion-photo-in`   | 450ms  | Gallery crossfade in            |
| `--motion-photo-out`  | 450ms  | Gallery crossfade out           |
| `--motion-hero`       | 1100ms | Hero photo settle               |
| `--motion-float-loop` | 7s     | Floating product drift loop     |

Easings: `--ease-out: cubic-bezier(0.22, 1, 0.36, 1)` (entrance),
`--ease-standard: cubic-bezier(0.4, 0, 0.2, 1)` (state),
`--ease-spring: cubic-bezier(0.34, 1.4, 0.64, 1)` (cart bump only, ≤1.04 scale).

Classes (all pure CSS transforms/opacity, GPU-friendly):

- `.float-products` (on a ProductGrid with `floatProducts`) — featured tiles
  only: drift + rotate3d wobble inside a `perspective: 900px` frame (2D-based
  3D illusion), entrance `1.05 → 1` settle, layered depth shadow. The loop
  runs only while the wrapper carries `.is-motion-inview` (toggled by
  MotionRuntime's IntersectionObserver) and never runs under reduced motion.
- `.promo-reveal` — banner headline, copy, badge and CTA entrance stagger
  (60–80ms apart via nth-child).
- `.shop-now-cta` — shared Shop Now behaviour (§5).
- `.detail-product-img` / `.is-leaving` — stacked gallery layers; the incoming
  frame settles from 1.02 while the outgoing one fades and scales away (PDP
  gallery, thumbnail selection and colour-variant switches).
- `.is-cart-bumping` / `.cart-fly-img` — add-to-cart icon pop and flying
  thumbnail, created by MotionRuntime only after a successful add.

**Reduced motion**: every keyframe above has a `prefers-reduced-motion: reduce`
counterpart that renders the finished frame (opacity 1, no transform, no loop).
No scroll-jacking, no smooth-scroll libraries, no parallax on text, no
animation libraries (no GSAP/Three.js/WebGL/framer-motion added).

## 9. Performance rules

- Animate `transform` + `opacity` only; never `top/left/width/height/filter`.
- Loops only on ≤4 featured tiles and only while near-viewport.
- No CLS: fixed aspect ratios on all media, reserved space for badges/toasts.
- Keep JS animation-free where CSS suffices; the only JS motion is the
  add-to-cart flying thumbnail (rAF-free, CSS transition driven).

## 10. Accessibility floor

- `prefers-reduced-motion` respected everywhere (§8).
- Visible `:focus-visible` rings on all interactive elements.
- Keyboard: every hover affordance has a focus equivalent; drawers trap and
  restore focus (already shipping).
- Status updates (`aria-live`) for cart and form feedback (already shipping).
- Minimum target 44×44 with 8px separation (UI/UX Pro Max touch rule).

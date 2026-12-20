# NEXTVO Storefront — Agent Instructions

This repository is the customer-facing NEXTVO dropshipping storefront (Next.js 16,
React 19, TypeScript, Supabase, Vitest). This document is the project-level agent
instruction contract. Follow it for every task.

## 1. Installed skills (workspace: `.agents/skills/<name>/SKILL.md`)

Skill payloads live in `.agents/skills/` (portable SKILL.md format, installed at
workspace level). Read the relevant SKILL.md before starting matching work.

**Development workflow (Superpowers — obra/superpowers):**
`sp-brainstorming` (requirements before creative work), `sp-writing-plans`,
`sp-test-driven-development`, `sp-systematic-debugging`, `sp-executing-plans`,
`sp-subagent-driven-development`, `sp-verification-before-completion`,
`sp-requesting-code-review`, `sp-receiving-code-review`.

**Engineering skills (Addy Osmani — addyosmani/agent-skills):**
`planning-and-task-breakdown`, `spec-driven-development`, `incremental-implementation`,
`test-driven-development`, `debugging-and-error-recovery`, `code-review-and-quality`,
`accessibility-engineering`, `performance-optimization`, `git-workflow-and-versioning`.

**Design and UI:** `ui-ux-pro-max` (nextlevelbuilder; installed via
`uipro init --ai universal`), `frontend-design` (anthropics/skills),
`design-taste-frontend`, `design-system`, plus the numbered frontend skill library
(`01-frontend-architecture` … `70-frontend-skill-router`).

**Testing:** `webapp-testing` (anthropics/skills — Playwright-based browser checks),
`55-frontend-testing`, `54-visual-regression`, `56-browser-debugging`.

**Precedence (avoid conflicting instructions):** project rules in this file >
`sp-test-driven-development` (the operating TDD loop; `test-driven-development`
from Addy Osmani is the complementary checklist) > `sp-systematic-debugging` for
debugging (with `debugging-and-error-recovery` as reference) > `sp-requesting-code-review`

- `sp-receiving-code-review` for review flow (with `code-review-and-quality` as the
  quality checklist) > all other skills for their domains.

## 2. Development workflow (essential)

1. **Understand before changing.** Read the code you are about to modify and its
   tests. Every change needs a purpose, a plan and a verification method. Do not
   change things merely to demonstrate activity. Do not label something broken
   merely because you would have built it differently.
2. **Plan visibly.** Keep `tasks/storefront-plan.md`, `tasks/storefront-todo.md` and
   `tasks/storefront-progress.md` accurate. Small, independently verifiable tasks.
   Update the ledger after every meaningful step.
3. **Incremental implementation.** Smallest appropriate change that solves the root
   cause. Preserve working functionality. No drive-by rewrites.
4. **Design contract.** `docs/design-system.md` is the design law: NEXTVO branding,
   DM Sans, existing retail colour tokens (ink `#0f172a`, accent `#2563eb`,
   deal `#e11d48`, emerald `#059669`), existing breakpoints and assets. Never swap
   the theme for a generic one; reuse tokens; no Tailwind/Bootstrap additions.
5. **Motion contract.** CSS-based motion only (`src/styles/motion.css`,
   MotionRuntime). Banned in motion contexts (tests enforce): `three`, `webgl`,
   `canvas`, `gsap`, `framer`, `lottie`. Floating/3D treatment only on hero/featured/
   new/promo showcase surfaces; ordinary catalogue cards stay lightweight.
   Always honour `prefers-reduced-motion`.

## 3. Data honesty rules (hard requirements)

- **No fake data ever**: no invented products, stock, prices, delivery fees or
  timelines, promotions, return promises, testimonials, order counts or sales.
- Show operational promises only from configured store settings.
- Empty catalogue → correct empty state; never fill sections with invented items.
- Migration `013_nezuko_voice_and_usage.sql` is marked **NOT APPLIED**; never claim
  it is applied. Never run SQL against production. Never destructively migrate.
- Never expose service-role keys, Paystack secrets or AI provider keys to the
  browser or to logs.

## 4. Testing rules (essential)

- Repository scripts only: `npm run format:check`, `npm run lint`,
  `npm run typecheck`, `npm test`, `npm run build`.
- **TDD for behavioural changes:** write the failing test first, watch it fail for
  the right reason, implement minimally, watch it pass, then refactor. Never delete
  or weaken existing tests to get green (`tests/unit/variant-image.test.ts`,
  `overlay-layout.test.ts` and others encode hard invariants).
- Run order that works here: `npm run format` → `npm run build` → `format:check` →
  `lint` → `typecheck` → `npm test` (stale `.next/types` otherwise).
- Browser verification uses Playwright (see `webapp-testing` skill): real rendered
  pages, mobile (320–412px) and desktop viewports, screenshots as evidence,
  console/network error inspection. Never claim untested results.

## 5. Debugging process (essential)

Follow `sp-systematic-debugging`: reproduce → read the actual error → form ONE
hypothesis → test it with a controlled change → verify → record. No random fix
loops. Measure before performance claims. Investigate root causes (stacking
context, cascade, race conditions), not symptoms (do not "just raise z-index").

## 6. Completion requirements (essential)

Follow `sp-verification-before-completion`: **evidence before claims**. A task is
complete only when: code + tests written, focused tests pass, relevant regression
tests pass, the full pipeline (format:check, lint, typecheck, test, build) has run
with captured results, the diff reviewed, ledger updated. Never report a test as
passing if it was not executed in this session. Never report deployment success
without verification. Stop only for genuine blockers (missing credentials, owner
approval required for production database/payment actions, destructive operations,
business policy decisions that cannot safely be inferred) — and document them.

## 7. Git and delivery

Work on the session branch; logical, reviewable commits; never commit to `main`
directly; never rewrite unrelated files. Pull requests are opened for owner review
and are **never merged or deployed without explicit owner approval**.

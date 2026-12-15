---
feature: menu-trigger-placement
status: delivered
updated: 2026-12-15
branch: fix/menu-trigger-placement
worktree: .worktrees/menu-trigger-placement
base: 2fe397d030
commits: 2fe397d030..42c574d820
---

# Ellipsis menu placement and sidebar menu regression tests

English | [中文](menu-trigger-placement.zh.md)

## Report

**What was built** — The shared ellipsis button now opens its popup anchored to the button element itself: the card pins above or below with the 4px gap against the trigger's real box, keeps that side while async actions arrive, re-fits on viewport resize, and never covers the button, so a second click closes the menu instead of selecting a covered action. Pointer and keyboard context menus keep the existing press-point placement, now actually at the pointer: the `ContextMenu` wrapper's obsolete `display: contents` class was deleted because it suppressed the anchor span's layout box, which made CSS anchor resolution fall back to the viewport's right/bottom corners.

**What was built (continued)** — The sidebar browser tests now distinguish every entry point: the Session menu pins 12 actions and 4 separators with a full ordered snapshot; the Workspace row verifies the 7-action project menu at two distinct pointer positions with per-press coordinate alignment while the ellipsis keeps the 3-action registry menu; the cross-window shortcut case runs isolated, and an `afterEach` Escape prevents a failed case from covering the next one's rows. The trigger element reference is released when the dismiss fade ends, and the popup stays anchored through dismiss and replace fades.

**Verification** — `pnpm vitest run --config vitest.web.config.ts apps/web/tests/context-menus.e2e.ts --project web`: exit 0, 33/33 passed on the final tree (all cases × MacIntel/Win32/Linux x86_64, no skips, forced clicks, fixed sleeps, or raised timeouts). `pnpm vitest run packages/client/ui-workspace/tests/ packages/client/ui-primitives/tests/`: 2780/2785; the 4 `markdown-file-links` failures reproduce identically on master 2fe397d030 (pre-existing, verified separately), `atoms` passes 62/62 after its one-decision-read contract update. Focused menu specs plus ui-context-menu: 111/111. `pnpm run typecheck`, `pnpm run build:check`, and `pnpm run build:artifacts` all exit 0; oxlint on the touched packages reports 0 errors. `verify-translation-pairing` records the spec and both README pairs; the corpus-wide pairing and `verify-md-links` failures (`context-recovery-map.i18n.yaml`, `prism-browser/README.i18n.yaml`, `module-graph.md` → retired `ui-brand-official`) reproduce at the base commit and are outside this change.

**Journey log** —
- The Workspace "double-menu race" was a misdiagnosis: Rows.tsx deliberately gives the secondary press a full project menu and the ellipsis the shared registry menu; the real defect was the press-point card landing at the viewport corner.
- `ContextMenu.module.css`'s `display: contents` predates the point-anchor span becoming `position: fixed`; keeping it killed the anchor box, and CSS anchor() failures surface as right/bottom corner insets — only a coordinate assertion could see it.
- Clearing the trigger-element observable in `cancelOpening` dropped the anchor mid-fade (the effect cleanup removes `anchor-name`); the reference is released at the close timer instead, keeping dismiss and replace fades anchored.
- Declaring `externalAnchor` after the reset effect that reads it crashed with a TDZ ReferenceError; hooks read by dependency arrays must be declared first.
- jsdom zero rects make the below side always fit, so element-mode wiring tests stub a `DOMRect` and flip it on resize to discriminate the decision; Playwright `boundingBox()` returns `{x, y, width, height}` without `top`/`bottom`.

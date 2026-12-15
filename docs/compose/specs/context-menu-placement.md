---
feature: context-menu-placement
status: delivered
updated: 2026-12-15
branch: fix/context-menu-placement (worktree .worktrees/context-menu-placement)
commits: 0baab89c68..7bc1407641
---

# Context-menu placement, open-with, and web-link actions

English | [中文](context-menu-placement.zh.md)

## Report

**What was built** — A pointer-anchored context popup measures once before its first paint and decides one sticky side — below, above, or the window frame — per [menu-placement.ts](../../../packages/client/ui-primitives/src/client/menu-placement.ts), pinned through `data-menu-fixed-side` plus a scroll cap: content that arrives after opening extends in the chosen direction and scrolls instead of re-running the CSS flips; horizontal overflow still receives only the minimal drift, and a viewport resize re-fits from the original point. Consumers that reuse the component instance reset the decision when the point moves. A submenu closes once its parent row scrolls fully outside the parent card (degenerate rectangles never trigger it). The url menu of chat HTTP(S) links gains a non-interactive hostname heading (`URL.host` with its non-default port, tail-keeping clip), **Copy link text** (omitted when the text is empty or equals the address), and **Copy as Markdown link** (an empty label falls back to the address; brackets escape and separator-bearing destinations wrap in angle brackets); the chat forwards the visible text through ChatView's target switch, and targets without a text source keep the original three rows.

**Verification** — `pnpm run typecheck`, `pnpm run build:artifacts`, and `pnpm run build:check` all exit 0; oxlint on every touched file reports 0 errors (the repository-wide lint and doc-sync fail on prism-* files exactly as they do at 0baab89c68 — see Journey). Unit suites: menu-placement 7, menu-submenu (including the scroll-out close), the other menu specs 28, ui-context-menu 24, ui-open-in-app 18 (including clipboard rejection and the parseGfm re-parse), ui-chat 1108, markdown DOM parity 86 — all pass. Browser e2e `apps/web/tests/context-menus.e2e.ts` (once per platform, 3 platforms) passes 24 and fails 9, where the 9 are exactly 3 pre-existing tests × 3 platforms with signatures identical on a baseline worktree built at 0baab89c68; the three new tests (growth pins the edge, the roomier side wins when neither fits, the link target with text/Markdown copies) pass everywhere. The pre-fix red run recorded the menu opening at the pointer (top=392) and flipping to the window frame (top=12) after an injected row-height growth — precisely the jump this design removes.

**Journey log**

- The first `build:artifacts` ran while the sources were mid-edit and produced a mixed frontend bundle, so the red and green runs after it were untrustworthy; and pipes such as `pnpm ... | tail` masked two real failures (typecheck, client-bundle) as exit 0. Gated commands now run unpiped with a trailing `echo "gate:$?"`.
- Playwright's Chromium download is only reachable through the machine's local proxy (127.0.0.1:32808); its own downloader broke twice, so the already-downloaded full Chromium was copied and renamed as the headless shell to finish the local install (local cache only; the repository is untouched).
- A menu whose neither side fits opens already at its cap, so injected growth cannot raise the card height — detect growth through the viewport's `scrollHeight` delta there; a card-height poll only works on uncapped openings.
- Adding a field to `ContextMenuTargetMap` or `MarkdownMenuTarget` requires threading it through ChatView's Markdown target switch: the chat dropped `text`, and the url menu silently fell back to the old rows.
- Three context-menu e2e tests fail on this Windows host with identical signatures at the master baseline (separator count, shortcut poll, workspace menu rows); a throwaway baseline worktree confirmed them pre-existing, and they were not chased as regressions.

## [S1] Problem

After a secondary press, the menu sometimes lands away from the expected position, and the same happens entering the application submenu. The user hunts for the target again and may pick the wrong application while moving the pointer. Web links in chat already offer sidebar opening, external opening, and address copying, but the link text may hide the actual destination, and copying can lose the original wording.

The [root placement](../../../packages/client/ui-primitives/src/client/Menu.module.css) may switch to window alignment when space runs short. The [application submenu](../../../packages/client/ui-open-in-app/src/client/context-menus.tsx) can still refresh its rows after showing, and the [submenu](../../../packages/client/ui-primitives/src/client/useMenuSubmenu.ts) re-measures on size changes. Record the trigger point, layout viewport, menu rectangle, trigger row, and row changes across an actual jump before attributing the offset to any step.

## [S2] Design

### S2.1 The context menu hugs its trigger point

One opening records one trigger point. The mouse uses the menu event's coordinates at the secondary press; the menu key and Shift+F10 use the focused element's lower-left corner. Moving the pointer during asynchronous preparation does not move the point. A different target discards the previous opening's late results.

Open toward the lower right, keeping the existing 4 CSS pixel vertical gap and the 12 CSS pixel window margin. When horizontal space is short, shift left just enough to stay visible. When the space below cannot hold the menu but the space above can, open above. When neither side fits, take the roomier side — equal space keeps below — cap the height, and scroll inside the menu. Only when neither side holds one complete row does the card use the window's available height.

Placement completes before the first visible frame. Within one opening, hovering, highlight changes, application-list refreshes, and submenu expansion keep the root menu's pointer-side edge fixed. New content extends in the chosen direction and scrolls when too tall. Width growth corrects only the necessary horizontal distance. A layout-viewport change re-fits from the original point, keeping the existing page-zoom behavior. The shared Menu styles and focus management carry over; placement adds no motion.

### S2.2 The two open-with entries

In the Session menu's open-with submenu, the application list keeps a 4 CSS pixel gap to the parent card, its top edge aligned to the open-with row. When the right side cannot hold it, it expands leftward; when the bottom runs short, it moves up only as far as necessary. Crossing the hover gap keeps the child usable. Parent-list scrolling follows the trigger row, and the child closes when that row scrolls fully out of the visible area. When neither side fits, a click or keyboard confirmation swaps the original panel to the application list, and returning restores the parent row's focus and scroll position. Hover alone never swaps pages.

The document-preview toolbar's button of the same name chooses the previewer. Its menu opens below the button, end-aligned, moving up or to the nearer edge when space runs short. That entry changes only if an offset reproduces. Both entries keep their current candidate sources and selection behavior, and Escape cancels without executing.

### S2.3 Chat web links

Reuse the [chat Markdown link](../../../packages/client/ui-primitives/src/client/markdown/render.tsx) and the [existing URL actions](../../../packages/client/ui-open-in-app/src/client/context-menus.tsx). A secondary press or keyboard call opens exactly one link menu, without navigation or the parent message menu. The first row shows the parsed hostname and its non-default port in the existing secondary text style, keeping a long hostname's tail while assistive technology reads the full value. The row stays out of the keyboard walk, shows no user info, query, or fragment, and requests nothing from the network.

Sidebar opening, external opening, and address copying stay. **Copy link text** and **Copy as Markdown link** join them. The visible text comes from the triggering link, keeping nested emphasis text and excluding icons. When the text is empty or equals the address, the duplicate text copy is omitted, and an empty Markdown label uses the address. The copied address and Markdown destination keep the query and fragment. Label and destination escapes re-parse to the same text and the same address. The existing copy success and failure feedback carries over, with action names supplied by the dictionaries.

## [S3] Scope

- In scope: the global context-menu placement, the application submenu, a regression check of the previewer button placement, and the text of links already rendered as HTTP(S) in chat.
- Out of scope: fetching page summaries, recognizing URLs in plain text, new protocols, changing file or image menu priorities, modifying OS associations, and re-skinning menus.

## Tasks

- [x] T1 Record the jumps in a real browser and add placement regression cases that fail before the fix. (depends: none, covers: S2.1, S2.2)
- [x] T2 Fix the root-menu and open-with placement from the reproduced evidence, verifying keyboard, scrolling, and narrow-window behavior. (depends: T1, covers: S2.1, S2.2)
- [x] T3 Add the link target, text, and Markdown copy cases, wired into the existing URL menu and localized feedback. (depends: none, covers: S2.3)
- [x] T4 Update affected docs and snapshots, run the relevant tests, builds, and browser acceptance, and complete an independent review. (depends: T2, T3)

## [S4] Acceptance

- [ ] The [browser menu tests](../../../apps/web/tests/context-menus.e2e.ts) cover the window center, the corners, and a short window. The first visible frame meets S2.1 within 1 CSS pixel, and the last row stays reachable by scrolling.
- [ ] With ample space, the root menu's anchored edge drifts at most 1 CSS pixel across late application lists, pointer moves, highlight changes, and submenu expansion. A quick switch from a file to a link never lets old results change the new menu. The existing zoom test keeps passing.
- [ ] Verify left/right expansion, bottom-edge alignment, diagonal app selection, parent-list scrolling, and the single-panel return at 390 CSS pixels. The toolbar chooser aligns with its button, and Escape preserves the original choice.
- [ ] Both the secondary press and Shift+F10 show the correct host and usable actions on a chat text link. Tests cover nested formatting, bare URLs, brackets, parentheses, query parameters, fragments, and clipboard rejection. The copied Markdown re-parses to the same text and target.
- [ ] Opening the menu sends no request to the target page. Left clicks, modified clicks, image precedence, file links, blank-message gestures, and the disabled sidebar-browser rows stay as they were.

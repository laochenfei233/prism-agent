---
feature: menu-trigger-placement
status: designed
updated: 2026-12-15
branch: fix/menu-trigger-placement
worktree: .worktrees/menu-trigger-placement
base: 2fe397d030
commits: null
---

# Ellipsis menu placement and sidebar menu regression tests

English | [中文](menu-trigger-placement.zh.md)

## Report

Design draft. Users can click the same ellipsis button again to close its menu. Browser tests distinguish the sidebar menu entry points.

## [S1] Problem

The [shared button](../../../packages/client/ui-context-menu/src/client/Button.tsx) passes only its lower left corner. A menu opening upward can cover the button with its last action, so a second click may select that action. The [menu tests](../../../apps/web/tests/context-menus.e2e.ts) also undercount Session separators and expect identical Workspace actions from both triggers. The cross-window shortcut case timed out in the suite and passed alone. Its cause remains unconfirmed.

## [S2] Design

### S2.1 Keep the button accessible on either side

The shared ellipsis button supplies its trigger element to menu positioning. The button instance ID still controls the toggle. Actions retain the target captured at opening. Pointer and keyboard context menus keep their existing point placement.

When the whole menu fits below, place its top 4 px below the button. When only the upper side fits, place its bottom 4 px above the button. When neither fits, subtract the gap and viewport margins, choose the larger space, prefer below on ties and scroll inside the menu. When neither side fits one row, retain the viewport fallback with Escape and outside dismissal.

Keep the chosen side as asynchronous content grows. Recalculate from the current button rectangle on viewport resize. Close the menu and release the element reference on trigger unmount. A second click on the same button only closes the menu. Escape restores focus to the button if still mounted.

### S2.2 Check each Workspace trigger separately

A secondary click on the [project row](../../../packages/client/ui-workspace/src/client/rows/Rows.tsx) opens the full project menu. The ellipsis opens the compact menu. In the current Web fixture, the secondary click offers New session, Move to top, Move to bottom, Reveal in file manager, Rename, Delete workspace and Export project in order. The ellipsis offers Rename, Show in folder and Delete workspace in order. Check order and icons independently and allow one visible root menu per gesture.

Open and dismiss another menu far away, then right-click two distinct points on the project row. With enough room, the menu starts at the current pointer x coordinate and 4 px below its y coordinate. If displacement reproduces, compare event coordinates, anchor layout box and menu rectangle. Limit the fix to the positioning path covered by the failing case.

### S2.3 Session menus and cross-window shortcuts

In the current Web fixture, both Session triggers share 12 actions and four separators. Check the full ordered snapshot, icons and separator alignment. Opening a background Session menu preserves the active Session selection.

Set up the cross-window case independently. Verify that changing shortcuts in another window updates `aria-keyshortcuts` in the open menu and that Rename acts on the Session captured at opening. Even after assertion failures, dismiss outstanding menus, close the auxiliary window and restore shortcut preferences changed by the test.

## [S3] Scope

- Include shared button placement, sidebar browser tests, their snapshots and a project row positioning fix if reproduced.
- Exclude action changes or reordering, shortcut synchronization redesign, browser installation and desktop packaging changes.

## Tasks

- [x] T1 Check each trigger independently, update the Session snapshot and record browser baselines for button overlap and project row coordinates. No dependencies.
- [x] T2 Implement element placement for buttons and cover geometry, focus and unmount in tests and component documentation. Depends on T1.
- [x] T3 Isolate cross-window test state and address project row displacement according to T1 measurements. Depends on T1.
- [ ] T4 Run focused unit tests, the full menu browser suite, type checks and build, then complete independent review. Depends on T2 and T3.

## [S4] Acceptance

- [ ] Below, above and constrained placements with room for at least one row keep the menu clear of the button within 1 CSS px of the specified gap. A normal second click closes the menu, sets `aria-expanded` to `false` and invokes no action.
- [ ] Growth preserves the side, resizing recalculates placement and unmount dismisses the menu. Escape and outside clicks work in tiny windows. Existing pointer placement regressions pass.
- [ ] Both Session triggers match S2.3 for actions and separators. The cross-window case passes alone and in sequence, preserving selection and renaming the captured Session.
- [ ] Both Workspace triggers match S2.2 and successive secondary clicks use fresh coordinates. Retain expansion, rename, delete confirmation, folder context menu and path copy checks.
- [ ] All menu tests pass in Chromium under MacIntel, Win32 and Linux x86_64 platform emulation without skips, forced clicks, fixed sleeps or longer timeouts.

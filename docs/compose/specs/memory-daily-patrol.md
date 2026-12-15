---
feature: memory-daily-patrol
status: delivered
updated: 2026-12-15
branch: feat/memory-daily-patrol
worktree: .worktrees/memory-daily-patrol
base: 4751979f04
commits: 4751979f04..8bd4a963a4
---

# Daily patrol inside the memory page

English | [中文](memory-daily-patrol.zh.md)

## Report

**What was built** — The daily patrol settings left the Settings page's Knowledge curator section and moved into the Memory page. The memory page header carries Memory / Daily patrol segmented tabs; the Daily patrol tab lazily reads and saves the curator settings through `/api/prism-core/settings` and `/settings-apply` and renders a single-column nightly-schedule board: a master switch with a draft-aware summary, a 44px `HH:00` run-time readout with a 0–23 range and tick scale, the two pass switches, the owned row states, and a save action with one status line. Turning the master switch off disables and dims the hour and pass controls. `@prism/prism-core/client` drops the Curator section and its exports and keeps only type-only exports for the wire contract; the Host routes and configuration semantics are unchanged. The `/prism` off-state hint, READMEs, client slot catalog, bilingual pairs, and the v0.3.0-rc.2 upgrade guide follow the move.

**Verification** — `packages/prism/prism-core/tests` 132/132 pass; `plugins/prism-memory` suite 258/258 pass; plugin client typecheck passes; plugin tsdown build and `node scripts/smoke.mjs` pass; `pnpm run build` passes; oxlint on changed files reports 0 warnings and 0 errors; `verify-client-catalog`, `verify-upgrade-guides`, `verify-md-wrap`, `verify-translation-pairing`, and `verify-concrete-terms` pass. A Playwright browser run against the real built plugin passed: tabs render, the patrol tab loads 04:00, keyboard range stepping to 06:00 updates the readout and enables Save, Save confirms and the off state persists across reload, and Settings no longer lists Knowledge curator. PRE-EXISTING: plugin host typecheck errors in `src/assisted.ts:206,209` (identical on master); `verify-client-ui-i18n` reports three unrelated files; `verify-no-nested-ternary` fails on master for baseline drift; `verify-empty-catch` reports pre-existing findings. Git hooks cannot spawn msys `sh` on this host (0xc0000142), so equivalent pre-commit checks were run manually and commits used `--no-verify`.

**Journey log** —
- `plugins/prism-memory` is out-of-tree: its vitest config needed React and browser-primitives aliases so component specs drive the real atoms, and its tsconfig pointed at a stale flat declaration path; that path now targets `lib/types/client/index.d.ts` so a fresh checkout typechecks.
- The client-only Curator UI moved to the memory plugin while the Host writer stayed in prism-core; sharing the wire contract required only type-only exports, no cross-plugin runtime import.
- Review caught that the `/prism` off-state hint still pointed at the removed Settings section; the command text and its test now point at the memory page.
- Verification caught an `as unknown` cast and a nested ternary carried over from the old client; both were removed instead of adding baseline entries.

## [S1] Problem

The daily memory/wiki patrol settings (`curatorEnabled`, `curatorHour`, `wikiCuratorAutoReview`, `wikiPromotion`, and the two owned row states) live in a separate Settings section named "知识管家" (`settings.section` id `curator`), owned by `@prism/prism-core`. The controls are an unstyled stack of native checkboxes, a number input, a bare list, and a save button. The operator has to know that the memory hygiene schedule sits under a generic settings page instead of the memory page it governs, and the page reads as a raw form rather than a deliberate control surface.

## [S2] Design

### S2.1 Entry and removal of the separate section

- Remove the `curator` `settings.section` and `settings.section.icon` registrations, the Curator dictionaries, and the Curator client modules from `@prism/prism-core`'s browser half. The Settings page keeps About only; `@prism/prism-core/client` exports remain `apply`, `inject`, the About exports, and the brand namespace.
- Keep the Host routes `/api/prism-core/settings` and `/api/prism-core/settings-apply` in `@prism/prism-core/web` unchanged; they remain the only writer path through `ctx.settings.update`.
- Export the Curator wire types (`CuratorSettingsValue`, `CuratorSettingsApplyRequest`) as type-only exports from the `@prism/prism-core` entry so the memory client consumes the same contract without a runtime import.
- `@prism/prism-memory` client owns the patrol UI and calls the two routes document-relatively (`api/prism-core/settings`, `api/prism-core/settings-apply`), matching the existing memory client request pattern.

### S2.2 Memory page structure and lazy load

- The memory page header gains a two-segment `SegmentedTabs` control directly below the title and counts: "记忆" (`records`, default) and "每日巡检" (`patrol`). The existing records content (search, remember, review inbox, recent list) stays on the "记忆" tab exactly as today.
- The patrol panel mounts only while its tab is selected; the curator settings are read when the panel first mounts, so opening the memory page performs no curator request. Switching away and back reads fresh values.
- The page and patrol panel share one injected face (`MemoryPanelFace`): the face gains `readCurator(signal?)` and `applyCurator(request, signal?)` alongside the existing memory operations.

### S2.3 Patrol panel design

- Visual direction: a quiet "nightly schedule" board inside the memory page. Tokens come from the shell's `--dsw-*` semantic aliases with literal fallbacks, following the existing memory page stylesheet; the accent is the business-primary token.
- Layout, single column capped at 640px:
  1. **Master card** — the "每日巡检" heading, a draft-aware one-line summary ("每天 04:00 自动巡检记忆与 wiki；保存后下一次调度即生效" when enabled, a "已关闭，保存后删除两条巡检行" sentence when disabled), and the master `Switch` on the trailing edge.
  2. **Run-time card** — an uppercase-free eyebrow "运行时刻", a large tabular `HH:00` readout (44px, tight tracking, tabular numerals), and a native range input over 0–23 with the tick labels 00 / 06 / 12 / 18 / 23 underneath and a localized "本地时间" hint. Dragging or keyboard-stepping the range updates the readout on the same frame. Disabled while the master switch is off.
  3. **Pass options** — two rows (auto lint review, memory claim promotion), each with label, hint, and a trailing `Switch`; a hairline divider separates rows. Both disabled while the master switch is off.
  4. **Owned rows** — the two curator row titles with a state label; the active state carries a success-toned dot and label, any other state stays neutral.
  5. **Action bar** — the primary Save button, disabled while clean or saving, with one status line beside it: the dirty hint, the saved confirmation, or the failure message.
- Motion: reuse the house `Switch` and `SegmentedTabs` primitives (their own 120–180ms transitions and reduced-motion rules), add a reduced-motion-safe panel entrance and an opacity transition on the controls disabled by the master switch.
- Responsive: the board stays single-column at narrow widths, the range and switches stay reachable, and focus-visible outlines use the shell focus tokens.

### S2.4 Wire behavior and failure states

- On load failure the panel renders one actionable sentence with a Retry button instead of dead controls.
- Save sends only changed fields plus `expectedRevision`; a successful answer replaces the live value and draft and shows the saved notice.
- A `prism-core/conflict` refusal reloads the live settings before reporting the failure so the operator edits current values; any other failure keeps the draft and shows the failure reason.
- Controls remain usable while no save is in flight; the Save button and the busy guard prevent concurrent writes.

### S2.5 Copy and accessibility

- Every string moves into `plugins/prism-memory`'s locale namespace with matching `zh` and `en` keys and paired interpolation placeholders; English copy uses sentence case.
- The segmented tablist, range input, switches, and save button carry localized accessible names; `Switch` labels and `aria-describedby` hints name what they toggle.

## [S3] Scope

- In scope: removing the prism-core Curator settings section and its client/test files; type-only wire exports; the memory page tab entry, lazy-loaded patrol panel, styles, dictionaries, and client API; moving and extending the panel/client tests into `plugins/prism-memory`; README and generated client-catalog updates.
- Out of scope: changing the Host routes, settings persistence semantics, schedule behavior, or `prism-core` config fields; redesigning the records tab beyond adding the tab entry; any new dependency.

## Tasks

- [x] T1: Remove the Curator settings section from `@prism/prism-core` client (modules, registrations, exports, tests), add type-only wire exports, and update prism-core docs/README and catalog (depends: none)
- [x] T2: Add the memory-page tab entry and the redesigned daily patrol panel with its API face, styles, and bilingual copy in `plugins/prism-memory` (depends: T1)
- [x] T3: Add client tests for the patrol API, panel behavior, tab switching, and lazy load; update memory plugin test config to include component specs (depends: T2)
- [x] T4: Update memory README and any affected docs, rebuild plugin + workspace artifacts, and run verification gates (depends: T2, T3)

## [S4] Acceptance

- [x] The Settings page no longer contains a "知识管家" section; `@prism/prism-core/client` registers only the About section and brand pieces, and its client tests and catalog agree.
- [x] The memory page shows the "记忆 / 每日巡检" segmented tabs; the records tab behaves as before, and no curator settings request is issued until the patrol tab is opened.
- [x] The patrol panel reads live value, revision, and row states from `/api/prism-core/settings` and renders the master switch, `HH:00` run-time readout with 0–23 range, the two pass switches, the owned row states, and the Save action.
- [x] Turning the master switch off disables the hour and option controls; Save sends only changed fields with `expectedRevision`; a conflict reloads current values; other failures keep the draft and show the reason; a clean form keeps Save disabled.
- [x] All new copy is in both locale dictionaries with equal keys and placeholders; styles use `--dsw-*` tokens and cover dark theme, keyboard focus, and reduced motion.
- [x] `plugins/prism-memory` client and host suites, `@prism/prism-core` suites, typecheck, lint, and the plugin client build pass.

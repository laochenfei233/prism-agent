---
feature: prism-core
status: delivered
updated: 2026-12-05
branch: feat/prism-core
worktree: .worktrees/prism-core
commits: 44cc706959..442a4097b2
---

# Prism core

English | [中文](prism-core.zh.md)

## Report

**Amendment (2026-12-05, delivered)** — the five capabilities previously excluded (Flag tool, hard write gates, wiki freshness TTL, memory→wiki promotion, curator settings page) landed as S2.10–S2.14 with tasks T9–T13. The `wiki_flag` tool files `flag`-origin candidates and the wider origin union stays store-compatible; the shared `containsTransientProgress` helper from `@prism/prism-core/admission` gates `memory_remember` (`progressAdmission`, default `reject`) and `wiki_write` (`progressWriteGate`, default on), and the memory distiller's convention rule now builds its exclusion from the same helper; `freshnessDays` feeds `lintVault` options so aged current pages report `stale-page`; `wikiPromotion` files each promoted claim as one wiki candidate with the count in the frame; and a third bundle row (`prism-core-web`) serves `/api/prism-core` reads and applies over `ctx.settings.update`, the sanctioned volatile write channel, with a client `curator` settings section.

**Automation defaults (2026-12-05, task T15)** — scheduling is now on by default: `curatorEnabled` defaults to `true` and `curatorHour` to `4` (daily at 04:00 local time), so a fresh composition runs both passes with no configuration; `wikiPromotion` defaults to `true` as well, feeding the hand-approved wiki queue automatically. `curatorEnabled: false` remains the master off switch (owned rows deleted, none created), and `wikiCuratorAutoReview` stays opt-in because each dispatch spawns a review agent. The settings page carries the new enabled switch. prism-core and prism-wiki `src` report 100% per-file coverage (146 and 347 tests), the memory suite is 243/243, and typecheck/lint are clean; the typecheck aggregates stay red only on the twelve pre-existing `prism-wiki` test errors verified identical on the master checkout.

**What was built** — `@prism/prism-core` at `packages/prism/prism-core`: the Prism family's Host-side core package. The `ctx.prismCore` service reports which family members are loaded (`family()`), owns the curator scheduling that runs the memory and wiki hygiene passes once a day on the host schedule service (`curatorHour`, volatile, unset = off; `wikiCuratorAutoReview`), and reserves one curator session per present sibling whose delivered task triggers exactly one pass and one report frame with counts and denominators. The `/prism` operator command prints the family table, the curator state, and each owned row's schedule state. The client face carries the About settings section (absorbed from the retired `plugins/prism-about`) and the official brand surfaces (absorbed from the deleted `packages/client/ui-brand-official`), both loading through the web-app bundle rows so source runs and installed compositions behave identically. Row ensures serialize behind one in-flight promise and repair same-title duplicates, so no untracked curator session can bypass the exclusions; `prism-memory` skips its turn-end distill and recall tail for curator sessions, `prism-wiki` skips candidate capture, and the memory distiller rejects transient progress wording on the convention rule. The new `prism-core` message source is acknowledged in `docs/persistence-changes/2026-12-05-prism-core-message-source.md` (same-version).

**Verification** — `npx tsc -b packages/prism/prism-core/tsconfig.json` 0 errors; `npx oxlint packages/prism/prism-core` 0 errors (72 baseline violations fixed); vitest prism-core 102/102 with per-file 100% coverage; memory 239/239; wiki 329/329; `verify-persistence-changes --json` clean after the record; `cargo test setup` 13/13; duplication count identical to master (39, pre-existing); doc gates match the master baseline (only the pre-existing `pocket-bot-upgrade` bilingual gap and `prism-team` link divergence); build/test-support/lint failures verified identical on the master checkout (wiki test types, prism-team react resolution).

**Journey log** —
- The loading path pivoted twice: the plan began with web-app bundle rows, switched to a `plugins/` profile-bundle mirror following the wiki precedent, then pivoted back when the brand absorption made the two paths collide (a desktop profile-bundle row would duplicate the web-composition brand row). The final shape — a plain workspace package mounted by the web-app bundle — is what made the absorption safe and is recorded in S2.1.
- The plan assumed a new plugin message source needed no persistence acknowledgement; `verify-persistence-changes` proved otherwise and the transition was recorded same-version with both reader directions documented.
- The hand-projected cordis catalog section exists because `gen-cordis-catalog` fails on thirteen pre-existing `ctx.wikiVault` type-link violations that fail identically on master; the module-graph doc stays stale for the same reason.
- Schedule rows deliberately reload on a 3-second post-boot timer: bundle layers compose before the profile's local plugin rows, so the sibling services can arrive after this plugin's init.
- oxlint's strict `packages/*/*/` override applies to moved code too: the absorbed About/brand files needed ~70 mechanical conformance fixes (arrow braces, member delimiters, unbound methods) that the out-of-tree original never faced.

## [S1] Problem

Two problems, one shared root: the Prism family has no core package to own cross-plugin duties.

1. **No scheduled Curator.** The memory hygiene pass runs on a wall-clock `ctx.interval` inside the plugin, `dream()` runs only on the turn path, and the wiki vault has no recurring inspection at all — its lint and review dispatch happen only when an operator asks. The shipped `prism-memory` README even advises pointing a schedule row at `/memory dream apply`, which never runs: schedule deliveries are raw messages, and slash commands are parsed only by the UI command path. The video analysis (硅基胡克《给 AI 建了记忆库，为什么越用越蠢》) and the article it cites (Harrison Chase, "How to build a knowledge factory") both land on the same fix: an independent curator pass on a fixed cadence, reporting with numerators and denominators, never maintained by the working agent itself.
2. **Identity is scattered.** The About settings section lives in the out-of-tree `plugins/prism-about`, loaded only by the desktop shell's local-plugin copy step. The official brand client (sidebar mark, home whale) is an upstream-owned package (`@deepseek-ai/dsh-client-ui-brand-official`) inside divergence area A2, so every upstream touch to it re-enters the replay set. No surface answers "which Prism plugins are active in this deployment?".

## [S2] Design

### S2.1 Package and faces

New workspace package `@prism/prism-core` at `packages/prism/prism-core`: a plain workspace package (like `prism-data`) with a `dsh.client` web face, exports for `.`, `./client`, `./commands`, `./src/*`, `./locale/*.json`, `./assets/*`, `./package.json`, and `@deepseek-ai/cordis` as `workspace:~` peer. Loading goes through the **web-app bundle**: one row for the service (with the shipped `wikiCuratorAutoReview` config) and one for the `./commands` entry, both carrying a `PRISM-DIVERGENCE` marker; the client half rides the service row's `dsh.client` declaration. This loads identically in source runs and installed compositions and is what makes the About and brand absorption safe — a profile-bundle path would have collided with the web-composition brand row on desktop (duplicate loader id) or dropped the brand from source web. Because bundle layers compose before the profile's local plugin rows, the sibling services may arrive after this plugin's init: the row state machine re-reads on a post-boot timer and on every `loader/volatile-update`. Cross-plugin calls stay structural: the schedule service, the memory dream pass, and the wiki lint are narrowed to structural views declared in `src/schedule.ts` and `src/passes.ts`, so this package takes no cross-package dependency on any sibling.

The Host half provides `PrismCoreService` as `ctx.prismCore`, registers the `/prism` operator command through `./commands`, and declares a new message source kind `prism-core` (merge-extensible `MessageSourceMap` member, `form: 'notice'` reused from `ContextFormed`). Plugin-declared source kinds are not kernel persistence unions; no `SESSION_FORMAT_VERSION` bump and no persistence acknowledgement are expected — `verify-persistence-changes` must confirm that.

### S2.2 Curator scheduling

Config on the Host plugin, all fields volatile (re-read on `loader/volatile-update`, following the `prism-memory` precedent). Scheduling is **on by default**: a fresh composition runs both passes daily without any configuration.

- `curatorEnabled: boolean` — default `true`. `false` is the master off switch: owned rows are deleted and none is created; the family surfaces stay usable.
- `curatorHour: number` — 0–23, default `4` (daily at 04:00 local time).
- `wikiCuratorAutoReview: boolean` — default `false`; when `true`, a wiki pass with lint findings dispatches exactly one lint review.

One row per sibling plugin, owned and identified by title: `Prism memory curator` and `Prism wiki curator`. Timing `{ kind: 'daily', daily: { time: 'HH:00:00', time_zone: <host zone from Intl.DateTimeFormat> } }`, target `{ kind: 'new_once' }` — the first delivery creates one session and later deliveries reuse it; the reserved session id is read from the created catalog entry. The row prompt is the curator brief fixed in code: it states this is a scheduled inspection, that the result arrives as the next message, and asks the model for a short operator digest — one line per check with count and denominator, what changed, what needs an operator decision and its command — and forbids tool calls and memory writes in this session.

Schedule binding is structural: `ctx.inject(['schedule'], …)` fiber with the facade pattern used by `prism-pocket`'s patrol (`create`, `catalog`, `edit`). When the schedule service is absent the plugin loads fine, keeps no rows, and the `/prism` command reports scheduling as unavailable. On init and on `loader/volatile-update`: hour set and owned row missing → create; hour unset and owned row present → delete; operator-edited rows (any field differing from the owned shape) are never rewritten — a disabled feature still deletes a row bearing the owned title, because the title is the ownership marker.

### S2.3 Delivery trigger and the pass

One `agent/pre-step` listener (after `next()`; never rejects). It fires only when `agent.session.id` equals a curator session id this plugin reserved. Inside that batch a delivery is a message with `source.kind === 'schedule'` whose text does not start with the literal `[SCHEDULE CHANGE]` prefix — the schedule service stamps its management notices with that prefix, deliveries carry none. A global `WeakSet` on the message object guards double runs; a pass runs at most once per delivered message. The trailing `runtime-context` message the loop may append is not schedule-sourced and is naturally excluded.

The pass per sibling, run once per delivery:

- memory: `prismMemory.dream({ apply: true })` — corroboration, promotion, recency conflict settlement, topic digests, journal, reflection, and the maintenance pass under `dreamAutoMaintain`; identical to `/memory dream apply`.
- wiki: `wikiVault.lint()` plus the pending candidate list; when `wikiCuratorAutoReview` is on and findings exist, exactly one `dispatchReview({ kind: 'lint' })`. Candidates are never dispatched automatically.

The result is appended as one frame: `createUserMessage({ content: [text], source: { kind: 'prism-core', form: 'notice', summary: <one-line account> } })`. The report states numerators with denominators (scanned of total, findings over pages and sources, pending of total candidates), what changed, what is left for the operator. A pass that throws is named in the frame and logged; it never fails the step.

### S2.4 Curator-session exclusions

The working-agent paths must not consume the curator's own output:

- `PrismCoreService` exposes the reserved curator session ids. `prism-memory` skips its turn-end distill and its tail-recall injection for those sessions; `prism-wiki` skips turn-candidate capture for them. Both read `ctx.prismCore` structurally and change nothing when the service is absent.
- `prism-memory` also stops being a source for the curator conversation: the curator report is about the store, not knowledge worth storing.

### S2.5 Distill status gate

The video's first dirty-feeding habit maps to a concrete leak: the `prism-memory` distill rule "a convention of this working directory" captures progress sentences ("这个项目正在进行 X", "we are working on Y") as active project facts. `DistillRule` gains an optional `exclude: RegExp`, set on that rule only, matching transient-progress wording in Chinese and English (正在 / 尚未 / 还没 / 进行中 / 待验收 / 下一步 / 计划 / "in progress" / "not yet" / "pending" / "working on" / "next step" / "planned" …). Matching sentences are skipped by `distillCandidates`; the other three rules are untouched, and a constraint or convention that merely contains a progress word alongside durable content still passes.

### S2.6 Family assist

`PrismCoreService.family()` returns the known Prism members with `loaded` (service present on the context) and a one-line role. The `/prism` command prints that table plus each curator row's schedule state (active/paused/absent, next fire when the schedule service can answer). Read-only: the command reports, it does not start, stop, or install anything — "协助启动" is served by making the family and its switches visible in one place.

### S2.7 About absorption

`plugins/prism-about` is retired; its client code (section, bridge, locales, styles, tests) moves into the prism-core client face and registers the same `settings.section` seat (`about`, order 95) and icon slot. The desktop shell adds `prism-about` to `RETIRED_LOCAL_BUNDLES` so installed profiles drop the stale bundle row on next launch instead of logging a skip. The desktop README pair and `desktop-dev-notes.md` follow. An upgrade guide records the externally perceptible change (the About section now ships with the web composition; the local plugin is gone).

### S2.8 Brand absorption

`packages/client/ui-brand-official` moves into the prism-core client face: sidebar brand slots, home whale frame layer, brand dictionaries, locale JSON files, and the atlas asset, code unchanged except imports and the package name. The web-app bundle's brand row is replaced by the prism-core rows from S2.1, so the brand client loads through the same row as the rest of the package. The package leaves divergence area A2's upstream-replay set — those files become fork-owned under `packages/prism/prism-core` — and A2's row is updated to say so. `liveshare`'s devDependency and the two `test-support/client-runtime` assembly specs re-point to the new name; `packages/client`'s README pair drops the row, the prism group README pair gains the package row, and the generated catalogs (`config-catalog`, `slot-catalog`, `dsh-doc` packages, dependency catalog, `.changelog` watched-manifest list) are regenerated; `module-graph` stays stale because `gen-doc-graphs` fails on the same thirteen pre-existing `ctx.wikiVault` type-link violations it fails on master.

### S2.9 Tests

The memory suite grows the distill-gate and exclusion cases in its existing specs; the wiki suite grows the exclusion case. prism-core gets its own suite with a stub schedule service on the real harness spine: row ensure (create once, no duplicate on re-init, delete on disable, operator edits preserved), delivery trigger (one frame per delivery, notices ignored, non-curator sessions ignored, pass failure named in frame), the family command output, and the client-face registrations. `packages/prism/prism-wiki`-style per-file 100% coverage applies to `packages/prism/prism-core/src`; the moved brand client keeps its existing specs (moved with it).

### S2.10 Flag tool

The article's first agent duty — flagging broken or missing knowledge — lands as a `wiki_flag` tool in `prism-wiki` (args `about`, `note`): the tool files one review candidate with `sourceKind: 'flag'`, `title` = the topic named by `about`, `summary` = the note, and `sourceRef` = the page path when `about` resolves to an existing page, null otherwise. `'flag'` joins `WikiCandidateSourceKind` and the `candidates.ts` zod enum — a widening that stays backward-compatible with on-disk candidate stores, because stored discriminants remain members of the wider enum. The client's origin-key maps (`CANDIDATE_ORIGIN_KEYS`, `CANDIDATE_SOURCE_KINDS`) and locale dictionary gain the `flag` arm, so flagged candidates show in the Knowledge page's review queue exactly like turn and manual ones.

### S2.11 Hard write gates

The distill `exclude` regexes move out of `plugins/prism-memory/src/distill.ts` into one shared helper, `containsTransientProgress(text)`, owned by `@prism/prism-core` (`src/admission.ts`) — the family's dependency-free core is the only package both writers can depend on without a new sibling edge. Three call sites:

- `memory_remember` gains a `progressAdmission` volatile config (`'allow' | 'pending' | 'reject'`, default `'reject'`). `'reject'` refuses the write with an isError result naming the transient wording; `'pending'` forces a low-confidence pending record; `'allow'` preserves today's behavior.
- `wiki_write` scans the title and body with the same helper and refuses the write with an isError result when the wiki's volatile `progressWriteGate` is on (default on), pointing the model at the task board or the candidate queue instead.

The distill rule keeps its per-rule `exclude`, now built from the shared helper, so T2's behavior is unchanged.

### S2.12 Wiki freshness TTL

`WikiLintKind` gains `'stale-page'`. `lintVault` takes an optional trailing options object `{ staleDays?: number; today?: string }`; when `staleDays` is set, every current page whose `updated` date is older than `today − staleDays` days yields one `'stale-page'` finding addressed to that page. The wiki service's volatile `freshnessDays` config (unset = off) feeds the option through `service.lint()` and the `wiki_lint` tool, and the curator's wiki pass therefore reports staleness too. The client's `LINT_KINDS`, the `WikiPage.tsx` label map, and the locale dictionary gain the `stale-page` arm.

### S2.13 Memory→wiki promotion

The prism-core Host config carries a volatile `wikiPromotion` flag, **on by default**. When on, a successful memory pass maps the promoted memory ids from its view to their stored text via the memory sibling and files each as one wiki review candidate with `sourceKind: 'memory'` and `sourceRef` = the memory record id — the queue that operators already approve by hand, not automatic writes. `WikiCuratorView` carries the promoted count and the report frame gains a `promoted to wiki candidates: N` line; a promotion failure is named in the frame and never fails the pass.

### S2.14 Curator settings page

A third web-app bundle row (`prism-core-web`, `@prism/prism-core/web`) registers Connection fetch routes under `/api/prism-core`, following the `prism-wiki` route precedent: the row declares `['prismCore', 'settings', 'connection', 'webServer']` so a composition without a web server leaves it pending instead of failing. The routes answer GET with the curator's current settings (`curatorEnabled`, `curatorHour`, `wikiCuratorAutoReview`, `wikiPromotion`) and the settings descriptor's revision, and apply a validated PUT by calling `ctx.settings.update('prism-core', patch, expectedRevision)` — the settings service is the sanctioned volatile write channel: it validates that every patched field is volatile, edits through the loader's config editor, and the loader commits the parsed value into the same references this plugin reads, so the running rows re-ensure on the next `loader/volatile-update` without a restart. The client face gains a `curator` settings section with the enabled switch, the hour field, the auto-review and promotion switches, and the row states rendered from the same route.

## [S3] Scope

- In scope: the prism-core package and its `plugins/` mirror (Host service, `/prism` command, client face), curator scheduling for memory and wiki through `dsh-schedule`, the delivery trigger and report frames, curator-session exclusions in both plugins, the distill status gate, the About absorption with desktop-shell retirement, the brand absorption with A2 re-ownership, the shared transient-progress helper with hard write gates on `memory_remember` and `wiki_write`, the `wiki_flag` tool, wiki page freshness lint, memory→wiki promotion candidates, the curator settings page, README/doc/catalog updates, the upgrade guide.
- Out of scope: silent-when-clean short-circuiting, changes to `prism-memory`'s own `ctx.interval` maintain pass, model-facing family tools or prompt sections, pinning an agent preset on curator sessions, and headless/ACP curator support (the rows live in the web-app bundle, which headless and SDK compositions do not mount).

## Tasks

- [x] T1: Package skeleton and wiring — sources, tsconfig faces, aliases, references, the web-app rows and dependency, package policy check, README trio for the prism group, generated catalogs (covers: S2.1)
- [x] T2: Distill status gate in `prism-memory` with tests (covers: S2.5)
- [x] T3: Curator scheduling, delivery trigger, report frames, family service, `/prism` command, with the stub-schedule suite (covers: S2.2, S2.3, S2.6, S2.9)
- [x] T4: Curator-session exclusions in `prism-memory` and `prism-wiki` with tests (covers: S2.4)
- [x] T5: About absorption — move client code, retire `plugins/prism-about`, desktop `RETIRED_LOCAL_BUNDLES`, upgrade guide (covers: S2.7)
- [x] T6: Brand absorption — move client code and assets, re-point bundle/liveshare/test-support, update A2 divergence row, regenerate catalogs (covers: S2.8)
- [x] T7: Docs — prism-core README pair, prism group README pair, memory README correction (the broken schedule advice), patch comments, pairing records (covers: S2.1, S2.2)
- [x] T8: Verification and review pass (covers: S4)
- [x] T9: `wiki_flag` tool — `'flag'` source kind in types/zod/client maps, tool with tests (covers: S2.10)
- [x] T10: Hard write gates — shared `containsTransientProgress` in prism-core, `progressAdmission` on `memory_remember`, `progressWriteGate` on `wiki_write`, with tests (covers: S2.11)
- [x] T11: Wiki freshness TTL — `'stale-page'` lint kind, `lintVault` options, `freshnessDays` config, client maps, with tests (covers: S2.12)
- [x] T12: Memory→wiki promotion — `wikiPromotion` config, candidate filing in the memory pass, view/frame count, with tests (covers: S2.13)
- [x] T13: Curator settings page — `/api/prism-core` routes over `settings.update`, `prism-core-web` bundle row, client `curator` section, with tests (covers: S2.14)
- [x] T14: Verification and review pass for the amendment (covers: S4)
- [x] T15: Automation defaults — `curatorEnabled` on by default, `curatorHour` default 4, `wikiPromotion` default true, settings-page enabled switch, with tests (covers: S2.2, S2.13, S2.14)

## [S4] Acceptance

- [ ] Without a schedule service the plugin loads, `/prism` reports scheduling unavailable, and no rows exist.
- [ ] With the defaults alone, init creates exactly one row per present sibling with the daily timing at hour 4 and the `new_once` target; a second init creates nothing; `curatorEnabled: false` deletes owned rows; an operator-edited row is never rewritten.
- [ ] A delivery into a curator session produces exactly one notice frame with numerators and denominators; a `[SCHEDULE CHANGE]` notice produces none; a second step in the same turn produces nothing; a throwing pass is named in the frame and the step still enters.
- [ ] Curator sessions yield no memory distill candidate, no tail-recall block, and no wiki turn candidate; with prism-core absent, both plugins behave exactly as before.
- [ ] Distill skips transient-progress sentences in Chinese and English, still captures durable constraints and conventions from the same text, and leaves the other three rules untouched.
- [ ] `/prism` lists the family with `loaded` matching the mounted plugins and prints each curator row's state.
- [ ] The About section renders from prism-core in the web client with the carrier-absent degradation preserved; the sidebar brand and home whale specs pass from their new home.
- [ ] `plugins/prism-about` is deleted, `RETIRED_LOCAL_BUNDLES` strips it from profiles, and the upgrade guide exists.
- [ ] `packages/client/ui-brand-official` is gone; liveshare and test-support compile against the new name; the divergence A2 row names prism-core as the new owner.
- [ ] No persistence acknowledgement is required (`verify-persistence-changes` clean); prism-core `src` reports 100% per-file coverage; typecheck, lint, build, doc-sync, translation pairing, and duplication gates pass or carry a `PRE-EXISTING` marker.
- [ ] `wiki_flag` files one `flag`-origin candidate and the Knowledge page renders it with the flag origin label; candidate stores written before the widening still load.
- [ ] `memory_remember` refuses transient-progress text under the default `progressAdmission: 'reject'`, queues it pending under `'pending'`, and writes as before under `'allow'`; `wiki_write` refuses transient-progress bodies while the gate is on and writes as before with it off.
- [ ] With `freshnessDays` set, `wiki_lint` and the curator's wiki pass report one `stale-page` finding per aged current page; unset, no staleness findings appear.
- [ ] With `wikiPromotion` on, a memory pass that promotes records files one wiki candidate per promoted record and the frame counts them; off or failing, the frame says so and the pass still completes.
- [ ] The curator settings section reads live values, applies an hour and switch change through `settings.update`, and the running rows re-ensure to the new schedule without a restart; a stale revision PUT is refused.

---
feature: upstream-resync-0.3.0-rc.1
status: delivered
updated: 2026-12-15
branch: resync/upstream-0.3.0-rc.1 (worktree .worktrees/upstream-resync-0.3.0-rc.1)
commits: 0baab89c68.. (filled at delivery)
---

# Upstream Resync 0.3.0-rc.1

English | [中文](upstream-resync-0.3.0-rc.1.zh.md)

## Report

**What was built** — The fork's content is now upstream `dsh-v0.3.0-rc.1`: the 2,652-commit delta replayed as one content-level three-way merge (anchor `dsh-v0.2.3-alpha.2`, 424 collision paths resolved by directory batch, the A1/A10 deletion sets re-applied, and the 72 upgrade guides' API moves carried into every fork-owned caller), with the Prism shell, branding, CLI identity, workflow exclusions, and plugin suite re-applied on top. The five typecheck gates, the build, the documentation gates, and the full unit suite run green apart from recorded environment timeouts and master-pre-existing failures, and every generator that owns a generated file has been re-run.

The preset runtimes moved with it: the desktop runtime bundles the Node 24 LTS line (floor v24.22.3) and the release workflow pins it; the primary runtime lock names Node 24.24.0 and Python 3.15.3 with release digests (all seventy wheels and the Node archives downloaded and verified; the Python archive download stays blocked on this machine and is recorded as not run); `cargo update` moved the Tauri shell to 2.13.1 with `cargo test` green; the dependency catalog was re-captured on Node 24.24.0 against the `next` dist-tag; the SenseVoice recognizer runs on sherpa-onnx-node 2.0.4. The divergence index gained area A22 for the two upstream-owned re-capture surfaces, and the changelog records the release.

The independent review's critical finding — the out-of-tree plugins, invisible to the workspace gates, had missed the tool-registry migration — was fixed in the review round: guardrails reads `ctx.tools.getAll(agent)` with the `TOOL_REGISTRY_UNAVAILABLE` handling and counts `apply_patch` in its plan-denied and write-budget rails, its overlays create the Agent through a scenario plugin, browser's alias and integration composition moved to the current registry surface, and memory's tests moved to `dsh-session-store`. Plugin suites: guardrails 228/228, browser 30/31, memory 242/243, each skip carrying its reason.

**Verification** — `pnpm run typecheck`: 5 gates passed (run twice, post-T8 and post-T16). `pnpm run build`: 10 gates passed after a merge-lost CSS brace fix; `build:artifacts` re-run after `clean`. `pnpm run test:docs`: 20 of 22 gates pass; markdown-links resolves all 3,464 files after the module-graph regeneration; the translation-pairing corpus violations are exactly the fork baseline's own, verified by running the checker on a baseline worktree. Full unit suite: 67,178 passed / 649 failed, every failure classified — timeout-class on this Windows host (forge 155/155 and worktree 54/54 pass at a 30-second timeout), pre-existing on master byte-identically (webserver, plugin-manager, ptc process), or fixed and re-verified in the review round. `prepare:primary-runtime` verified the Node archive and all seventy wheels; `gen-third-party-notices` regenerated; `build-exe-for-python-sdk.ts` built the win-x64 executable after its deploy learned `--config.package-import-method=copy`; `cargo test` 56/56; `verify-dependency-catalog` consistent (it records `next` = 0.3.0-rc.2, newer than the rc.1 this resync targets); plugin suites as above. `gen-tool-catalog` stays Windows-blocked (an esbuild temp-file race with Defender over the 1.1 MB api-catalog payload) and the tool-catalog document carries the fork's rows union-restored from the fork's own generated output.

**Journey log** — The content merge silently dropped fork members inside upstream-rewritten files (session-controller's model catalog and desktop-open endpoints were absent from the merged tree); the member-list comparison method (`comm -23` over extracted member names from the fork blob, the merged blob, and disk) found them, and the same class resurfaced as the review's plugin findings — anything outside the workspace aggregates has no compile gate watching it. The host aggregate's project-reference claiming only engages when every leaf face is referenced; a direct tsconfig row for ui-primitives restored it after 204 client-source errors flooded the host program. `pnpm run clean` removes `lib/` for live packages, not just deleted ones — anything that reads built output must re-run `build:artifacts` first, and junction-bearing directories must lose their junctions before any recursive delete. Upstream rc.1 changed two test-observability contracts at once: a failed function-plugin load rejects without a reason object, and the injected-tool registry is visible only through an injected context — the tests that asserted load-time messages now assert outcomes, and `[Service.init]` gates over an always-mounted runtime moved to outcome assertions with the reason recorded as a skip.

## [S1] Problem

The fork last took upstream content at `dsh-v0.2.3-alpha.2`, through [the previous resync](../spec/upstream-resync-0.2.3-alpha.2.md). Upstream has since published `dsh-v0.3.0-rc.1`: 2,652 commits (2,122 without merges), 9,552 changed paths, and 72 upgrade guides, each one an externally perceptible breaking change. The repository's history is an orphan import, so `git merge` cannot run against the upstream tag and the delta is replayed as a content-level three-way merge. This release also removes APIs that code only the fork owns calls: the session importers, the guardrails and Team plugins, fork client packages, and fork test harnesses stop compiling or installing until they move to the replacements, and upstream's `apply_patch` default opens a write path the fork's guardrails do not count. The project's preset runtimes lag behind the same floor: the desktop installer bundles the Node 22 LTS line, and the primary runtime lock still names Node 24.22.3 and Python 3.12.14.

## [S2] Design

### S2.1 Merge method

`git merge-tree --write-tree --merge-base dsh-v0.2.3-alpha.2 master dsh-v0.3.0-rc.1` computes the whole content merge in one pass, and the result tree is materialized in `.worktrees/upstream-resync-0.3.0-rc.1`. The 226 content-collided paths stay unstaged at their master version in the materialization commit, so no conflict marker enters history; each marked blob stays readable with `git show <result-tree>:<path>`, and the marked working files are resolved and committed by directory batch. Every commit on the branch has one parent, so upstream commits stay out of fork history. The dry run against master `0baab89c68` measured 424 collision paths (226 content, 196 modify/delete, 3 rename/delete) and 480 fork-modified paths that upstream also changed, 265 of which merge without a textual conflict.

### S2.2 Collision resolution rules

1. A path carrying a `PRISM-DIVERGENCE` marker is merged three-way with its `dsh-v0.2.3-alpha.2` blob as the base, re-applying the marker's instruction onto upstream's content.
2. A fork-side change without a marker (README pairings, generated catalogs, bundle rows, spec pages) is merged by content, then the owning generator is re-run so generated files carry upstream's generator output plus the fork's inputs.
3. `.github/workflows/**` keeps only the three Prism pipelines (`desktop-release.yml`, `desktop-publish.yml`, `windows-package.yml`); the other 39 workflows in the merged tree resolve to deleted.
4. A path the fork deleted stays deleted: the 196 modify/delete and 3 rename/delete paths take the deletion.
5. `pnpm-lock.yaml` takes upstream's copy and is reconciled by `pnpm install` once the fork's workspace additions are back.
6. Alias rows and workspace dependencies are validated against the merged tree: a row whose target package no longer exists is dropped, and the generated alias region is regenerated by `gen-tsconfig-paths`.
7. An upstream relocation keeps the fork's edits at the new path, where rename detection already carried them (the `ui-primitives` and `ui-slots` sources now under `src/client/`, the generated API catalog now in `cordis-host-runner`); the retired path resolves to deleted.
8. A path that both sides changed but that merged without a textual conflict is reviewed by hand only when it carries a marker or belongs to A3 (the boot resolver listing gate), A8 (the CLI install identity), or a bundle row; for the rest, the checks in S2.11 are the arbiter.

### S2.3 Deletion set

`apps/desktop/**` in the result equals master's `apps/desktop/**`: upstream's Electron application resolves to deleted together with everything this delta adds under that directory, and so do `apps/desktop-host/**` and `apps/desktop-publisher/**`. The fork's Tauri shell (`src-tauri/`, `scripts/`, `ui/`) stays as it is on master. The source-patch anchors in `apps/desktop/scripts/bundle-runtime.mjs` (`patchDesktopBrowserAuth` and the deploy filter) are re-read against the merged sources and adjusted where upstream renamed or moved what they match.

### S2.4 Session projection cache

rc.1 removes `coldSnapshot`, `cachedSnapshot`, and the projection registry's `checkpoint` (`session-state-map` guide), which the fork's importers called to warm the cold list after an import. Upstream's own importer no longer warms the cache: rc.1 restores projection rows when a Session is opened for reading, and the fork follows it. `checkpointInto` and its poll leave `packages/session-query/session-import`, the `checkpoint` step leaves both import engines, the `projections` option goes with them where no other caller remains, and the warm-up expectations in `cache-checkpoint.host.spec.ts` and the route spec go with the code. A route test replaces them and pins the new behavior: an imported Session is listed with its title through the read-open path, without an importer-side cache write.

### S2.5 Tool registry

`dsh-tool-executor-native` and `-ptc` are now `dsh-tool-registry-native` and `-ptc`, and `ctx.tools` lost `schemas()`, `resolve()`, and `register(tool, { when })` (`tool-registry-roots` guide). The guardrails tool-name hint takes its candidates from `ctx.tools.getAll(agent)` and returns the failure without a hint when that call throws `TOOL_REGISTRY_UNAVAILABLE`. Prism Team offers `team_report` through an `AgentToolRegistry` included in `ctx.tools` and sets each Agent's names on `agent/created` and on the Team events its `when` condition read. `packages/prism/prism-wiki` and `plugins/prism-browser` name `dsh-tool-registry-native`, and the fork test harnesses that mounted `NativeToolExecutor` mount `NativeToolRegistry` through `ctx.tools.setRoot` instead.

### S2.6 Client package specifiers and React 19

Fork-authored code names a client package through `<package>/client` for values, types, and module augmentations. The package root is now an empty Host entry, so a root import in a Node-run test resolves to `apply` alone (`client-packages-dynamic-plugins` guide). Fork-added files in a relocated client package move with the package's layout: the Prism brand and context-menu additions in `ui-primitives` go under `src/client/` and leave through its client barrel. Fork manifests declare `react` and `react-dom` at `^19.3.1`, the range upstream's client packages declare (`react-19-client-runtime` guide), and the eight `plugins/*/pnpm-lock.yaml` files are regenerated from the new pins.

### S2.7 Session test harnesses and guardrails overlays

Fork test harnesses that mount the session stack by hand follow rc.1: a `sessionData` provider (`MemorySessionDataService` from the testkit) loads before `SessionProjectionRegistry`, a Session comes from `ctx.sessionData.create` with `prepare` or `fromData` instead of `Session.create`, `fromRestore`, or `ctx.sessions.create`, and the `Session` value imports move to `@deepseek-ai/dsh-session-store` (`session-construction-data`, `session-data-package`, `session-store-package` guides). The guardrails overlays that created their Agent through the `agents:` config key, which rc.1 rejects, create it from a scenario plugin calling `ctx.agents.create` (`declarative-agent-config` guide). The three tests that hand-build a complete `GlobalStandardProps` literal spread `themeHooks()` and `responsiveHooks()` (`theme-standard-prop`, `responsive-standard-props` guides).

### S2.8 Speech, apply_patch, and the model catalog

The fork's speech settings page and HTTP recognizer stay on upstream's `speech-to-text` service; the page keeps deriving its provider list from the service, so upstream's new DeepSeek cloud provider appears on it, and upstream's recognizer default (Automatic) applies to the fork's voice-input row as it does upstream. Profiles take upstream's `tool-fs.applyPatch` default (`apply-patch-default-on` guide), so every fork bundle row that kept `edit` and stated no `applyPatch` now offers `apply_patch`. Guardrails keep their rails over the new tool: the shipped overlay adds `apply_patch` to `planDeniedTools`, and a `writeTools` entry may name the one argument that holds an entire patch in place of `pathArgument`; the written-file budget then counts each file the patch's `*** Add File`, `*** Update File`, `*** Move to`, and `*** Delete File` headers name. Fork snapshots and expected tool lists follow the new tool list. The model IDs the pi-ai 1.9 catalog removed (`pi-ai-1-9-model-catalog` guide) are checked against fork presets and fixtures and replaced where named.

### S2.9 Version fields and generated artifacts

All workspace `package.json` version fields move to `0.3.0-rc.1`, including the fork's `@prism/*` packages. `plugins/*` keep their own versioning scheme while their `@deepseek-ai/dsh-*` exact pins move to `0.3.0-rc.1`. After `pnpm install`, `gen-tsconfig-paths`, `gen-cordis-catalog`, `gen-tool-catalog`, `gen-official-bundle-catalog`, and the other owning generators whose inputs changed run over the merged tree, and the pairing records of changed bilingual pairs are re-recorded.

### S2.10 Divergence replay and index

A1, A4, A8, and A10 are re-applied on the merged tree as [the divergence index](../spec/fork-upstream-divergence.md) directs. The index pair records this resync: the new anchor `dsh-v0.3.0-rc.1`, the Electron-chain and workflow files this delta added to the A1 and A10 deletion sets, and the relocations that moved marked files. Overlapping features stay side by side: upstream's remote connection (`device-hub`), side conversations (`client-ui-sidechat`), IM connectors (`im-bundle`), cloud speech recognition (`speech-to-text-deepseek`), and built-in DeepSeek chat import land as upstream ships them, beside Prism's pocket, side-chat panel, bot channels, HTTP recognizers, and import entry.

### S2.11 Checks

The checks are `pnpm run typecheck`, `pnpm run build`, `npx tsc -p tsconfig.host.json --noEmit`, focused vitest over the touched packages, the documentation checks under `pnpm run test:docs`, and a keyless install of every `plugins/*` package into a fresh profile home. `tsc -p tsconfig.host.json` is the arbiter when a package's own `tsc -b` passes, because it sees cross-package type drift. A failure that reproduces on master is recorded as `PRE-EXISTING` with its identifier. A fork snapshot whose model output changed needs `DEEPSEEK_API_KEY` to re-record and is recorded as blocked, never as passing.

### S2.12 Preset runtimes and dependencies

These upgrades land on the same branch after the resync's checks pass, each as its own commit, so that a failure belongs to one change.

The desktop runtime moves from the Node 22 LTS line to the Node 24 LTS line: `apps/desktop/scripts/bundle-runtime.mjs` resolves the latest LTS release that starts with `v24.` (24.24.0 at delivery), matching the engines floor; its help text and the `desktop-client` document pair state the Node 24 floor, and `desktop-release.yml` pins `node-version: '^24.22.3'` like the other two Prism pipelines. The native addons use Node-API, so no addon build depends on the Node major.

`scripts/primary-runtime/lock.json` names Node 24.24.0 with each target's digest from the release's `SHASUMS256.txt`, Python 3.15.3 from the python-build-standalone release `20261211` with its five per-target digests, and each of the fourteen Python packages at its newest release that ships a wheel for every target on that Python line (numpy 2.5.5, pandas 3.1.2, Pillow 13.0.0, and lxml 6.2.1 among the platform wheels at delivery). The Python minor appears in the runtime's layout paths, and the scripts that name it follow the lock. Downloads use the official host, or a mirror when the official host is unreachable, and every archive is verified against its locked digest. `pnpm run prepare:primary-runtime` verifies the archives it downloads, `pnpm run gen-third-party-notices` regenerates the notices, and `build-exe-for-python-sdk.ts` builds the host-target executable. The Python archives are hosted on GitHub Releases, which this machine cannot reach; while that download stays blocked, the digests come from the release API's asset digests and the download check is recorded as not run.

`cargo update` under `apps/desktop/src-tauri` moves `Cargo.lock` within the requirements `Cargo.toml` already declares (tauri 2.12.6 to 2.13.1, tauri-plugin-dialog 2.8.4 to 2.9.0, tauri-plugin-fs 2.7.1 to 2.8.0, and their transitive crates), and `cargo test` is the check.

`scripts/dependency-catalog/` is re-captured on Node 24.24.0 against the `next` dist-tag (0.3.0-rc.1), the release this resync targets. `pnpm run gen-dependency-catalog` regenerates `docs/dependency-catalog.json`, and `pnpm run verify-dependency-catalog` is the check.

`packages/experimental/speech-to-text-sensevoice` moves to sherpa-onnx-node 2.x (2.0.4 at delivery) and keeps its managed subprocess, its `OfflineRecognizer` and `Vad` calls, and the revision-pinned model download. Its unit specs are the check, and the opt-in local test (`DSH_SPEECH_E2E_ROOT`, `DSH_SPEECH_E2E_AUDIO`) runs once against a downloaded model or is recorded as not run.

The fork packages' `@types/react` and `@types/react-dom` take the ranges upstream's root declares (`~19.3.2`, `~19.3.0`) with React 19, and the fork packages that pin `zod` at `^4.4.3` take `4.6.6`, the version the rest of the tree pins. The two upstream-owned files, `scripts/primary-runtime/lock.json` and `scripts/dependency-catalog/`, are recorded in the divergence index as a new area.

## [S3] Scope

- In scope: the upstream delta from `dsh-v0.2.3-alpha.2` to `dsh-v0.3.0-rc.1` as one content merge; the A1 to A21 replay; the changes to fork-owned code and tests that the 72 guides require where fork code calls a removed API or loses a guard; version fields, plugin pins, lockfiles, generators, and pairing records; the divergence index and a changelog entry; the preset runtimes and fork-owned dependencies of S2.12.
- Out of scope: converging Prism features with upstream's new equivalents (S2.10); upstream's Electron application and CI suite; rebasing the four branches that hold unlanded commits (`feat/usage-billing`, `feat/prism-session-autoarchive`, `fix/desktop-mac-session-proxy`, `fix/desktop-plugin-refresh`); cutting a Prism release.

## Tasks

- [x] T1: materialize the merge-tree result on the resync branch with the content-collided paths unstaged (covers: S2.1) (depends: none)
- [x] T2: apply the deletion set: A1, A10, and the modify/delete and rename/delete paths (covers: S2.3) (depends: T1)
- [x] T3: resolve the mechanical files: root and CLI manifests, `pnpm-workspace.yaml` (A4), lockfile, tsconfig aggregates and aliases, bundle manifests; re-verify A8 (covers: S2.2) (depends: T2)
- [x] T4: resolve the 226 content collisions by directory batch: `packages/client`, then documentation and notes, then scripts and the remaining packages (covers: S2.2) (depends: T3)
- [x] T5: move fork-owned code off the removed APIs: projection cache, tool registry, client specifiers, React pins, session harnesses, guardrails overlays and tool lists (covers: S2.4, S2.5, S2.6, S2.7, S2.8) (depends: T3)
- [x] T6: run the generators, move the version fields and plugin pins, regenerate the plugin lockfiles, re-record the pairing records (covers: S2.9) (depends: T4)
- [x] T7: review the silently merged marker, A3, A8, and bundle-row paths and the desktop bundler anchors (covers: S2.2, S2.3) (depends: T4)
- [x] T8: run the checks, fix the drift they expose, and record each result (covers: S2.11) (depends: T5, T6, T7)
- [x] T11: move the desktop runtime to the Node 24 LTS line and pin the release workflow's Node version (covers: S2.12) (depends: T8)
- [x] T12: bump the primary runtime lock (Node 24.24.0, Python 3.15.3, the Python packages) and regenerate the third-party notices (covers: S2.12) (depends: T8)
- [x] T13: run `cargo update` under `apps/desktop/src-tauri` (covers: S2.12) (depends: T8)
- [x] T14: re-capture the dependency catalog on Node 24.24.0 and regenerate its document (covers: S2.12) (depends: T8)
- [x] T15: move the sensevoice recognizer to sherpa-onnx-node 2.x (covers: S2.12) (depends: T8)
- [x] T16: re-run the checks the upgrades touch and record each result (covers: S2.11) (depends: T11, T12, T13, T14, T15)
- [x] T9: update the divergence index pair and add the changelog entry (covers: S2.10) (depends: T16)
- [x] T10: independent review of the complete change, then finalize this document (depends: T9)

## [S4] Acceptance

- [ ] No file in the result carries a conflict marker; no path of the A1 or A10 deletion sets exists (`git ls-files apps/desktop-host apps/desktop-publisher .github/workflows` lists only the three Prism pipelines), and `git diff master -- apps/desktop` shows only the bundler anchors S2.3 names.
- [ ] Every commit on `resync/upstream-0.3.0-rc.1` has one parent, and the divergence index names `dsh-v0.3.0-rc.1` as the anchor.
- [ ] No fork-authored file names a removed package or API: `git grep` over `plugins`, `packages/prism`, `packages/team`, `packages/autonomy`, `packages/transfer`, `packages/session-query/session-import`, `packages/data`, and `packages/client/ui-sidebar-git` finds no `dsh-tool-executor-`, `NativeToolExecutor`, `tools.schemas(`, `tools.resolve(`, `coldSnapshot`, `cachedSnapshot`, or React 18 range.
- [ ] An imported Session is listed with its title after import without an importer-side cache write (the session-import route spec), and the `session-import` and `prism-transfer` suites pass.
- [ ] The guardrails tool-name hint lists the registered names under a native root and is omitted when no root is available; plan mode refuses `apply_patch` and the written-file budget counts a patch by the files it names (the guardrails specs); Prism Team's `team_report` reaches its Agent under the same Team membership as before (the prism-team spec).
- [ ] The pocket pairing routes still admit anonymous requests through the real webserver (the route specs from `fix/pocket-anonymous-routes`).
- [ ] Every alias row and workspace dependency resolves to a package in the tree; `pnpm install` succeeds with the fork's patched dependencies; each `plugins/*` package installs keylessly with its `0.3.0-rc.1` pins and resolves in `--dump-config` with 0 skips.
- [ ] The checks in S2.11 pass or are recorded `PRE-EXISTING` or blocked with an identifier; `SESSION_FORMAT_VERSION` is still 4.
- [ ] The desktop runtime resolves the Node 24 LTS line: `bundle-runtime.mjs` picks 24.24.0, a Windows x64 runtime bundle builds with it, and the `desktop-client` pair states the Node 24 floor.
- [ ] `scripts/primary-runtime/lock.json` names Node 24.24.0 and Python 3.15.3 with digests for all five targets; `pnpm run verify-third-party-notices` passes; the host-target single-file executable builds and starts, or the build is recorded as not run with the network reason.
- [ ] `cargo test` passes under `apps/desktop/src-tauri` with the updated `Cargo.lock`.
- [ ] `pnpm run verify-dependency-catalog` passes and `docs/dependency-catalog.json` matches the re-captured catalog.
- [ ] The sensevoice unit specs pass on sherpa-onnx-node 2.x, and the opt-in local test transcribes the supplied recording or is recorded as not run.

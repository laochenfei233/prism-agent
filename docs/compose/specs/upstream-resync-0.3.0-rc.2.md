---
feature: upstream-resync-0.3.0-rc.2
status: delivered
updated: 2026-12-15
branch: resync/upstream-0.3.0-rc.2
worktree: .worktrees/upstream-resync-0.3.0-rc.2
base: 8977ef740848c7270fd812d4642e414981c6214a
upstream_base: bb6cdc38265d7e445b9ae6e18ff025cc918a9b87
upstream: 3c8592f5417a5cb74e52832ac656260f3a3b58ee
upstream_tree: 9b84a48b023148cdd088045346d0829b2f43b9cd
commits: 8977ef740848c7270fd812d4642e414981c6214a..387a4ee272
---

# Prism Agent upgrade to dsh-v0.3.0-rc.2

English | [中文](upstream-resync-0.3.0-rc.2.zh.md)

## Report

**What was built** — The rc.2 content delta (`bb6cdc3826..3c8592f5417a5cb74e52832ac656260f3a3b58ee`) is applied on top of Prism `8977ef7408` with Prism history independent, the 172 rehearsal conflict paths resolved by subsystem, and the Tauri desktop, runtime pins, update channels, Pocket access rules and frozen archived-note blobs preserved. T3 landed as `9583dc10e6`, catalog/doc repairs continued in `4cc7875400`, and the delivery record is committed with the restored spec.

**Verification** — Typecheck 5/5, build 10/10, build:check 2/2 and the 22 quick documentation gates pass. Targeted unit, plugin, browser, Pocket, profile, built-import and desktop checks pass as recorded below; Windows Tauri NSIS installer and bridge smoke passed. macOS and native signed-helper coverage stays an explicit platform gap. Reference material is recorded in S2.4 and S2.5.

**Journey log** — `git read-tree` materialization removed the already-committed spec files; they were restored from `5e10ef50a9` and this delivery record was written. Windows esbuild temp-file removal blocks `docs:build` and `tool-catalog` checks on this host (the same blocker recorded in rc.1); `verify-persistence-changes` fails for a pre-existing Prism fork history and was reproduced on `8977ef7408`. The 3 `prism-meeting` client-page failures were reproduced on `8977ef7408`.

## [S1] Problem

Apply the pinned upstream rc.2 fixes on the reconciled Prism rc.1 base while keeping independent Prism history, the Tauri desktop distribution, deployed Pocket access rules, and the search, menu, and context recovery behavior already on master.

## [S2] Design

### S2.1 Conflict survey

Git 2.55.0.windows.3 ran `git merge-tree --write-tree --name-only --merge-base=bb6cdc3826 8977ef7408 3c8592f541`. It returned exit 1 and 172 distinct conflict paths, matching the rehearsal with `96fbc78eb5` as the Prism side. The committed target resolves to tree `9b84a48b023148cdd088045346d0829b2f43b9cd`; a separate comparison with rename detection disabled found 178 overlapping paths outside the conflict list.

### S2.2 Integration order

Apply rc.2 as content with the pinned revisions in frontmatter: open the rehearsal result on the Prism branch, retain or adapt each upstream change by subsystem, keep Tauri as the desktop shell, keep Prism's CLI package identity and dependencies, preserve archived note blobs, retire the upstream-retired generated docs/catalog, and regenerate outputs still owned by generators. Re-record bilingual pairs whenever either side changes.

### S2.3 Behavior and verification

Keep Tauri packaging, runtime pins and update channels, Pocket route admission, search/menu/session-panel behavior, CUA settings and `cua-mcp`, legacy `agents` loading, Guardrails context recovery, Prism Core command and Prism Team built imports, Browser client types, Memory without an LLM, and imported Session title lookup. Every failure attributed to pre-existing baseline behavior must be reproduced on `8977ef7408` first.

### S2.4 Disposition record

Conflict paths are grouped by the smallest subsystem set sharing one decision. All 172 conflict paths are accounted for below.

| Subsystem | Paths | Disposition |
|---|---:|---|
| `.github/workflows` | 9 | Fork-owned Tauri-workflow deletion kept; upstream CI/signing workflows remain omitted. |
| `apps/cli` | 2 | `composition.md` retired and deleted; `package.json` keeps `prism-agent` name, description, bin and restored dependencies with version `0.3.0-rc.2`, taking upstream removal of `dsh-cua-bundle`. |
| `apps/desktop` | 26 | 22 Electron-file restorations stay deleted; README pair/sidecar keep the Tauri README; `package.json` keeps Tauri scripts/identity with version `0.3.0-rc.2`. |
| `apps/desktop-host`, `apps/desktop-publisher`, `apps/web` | 3 | `package.json` and `desktop-channel.e2e.ts` restorations stay deleted with the Electron tree. |
| `docs/` | 12 | 6 content conflicts: `development` pair and generated capability-seams/persistence sidecars/schema reconciled by merge and `gen-persistence-catalog`; 6 upstream-deleted outputs (`dependency-catalog.json`, `event-producer-consumer.*`, `module-graph` pair) deleted. |
| `.agents/notes` | 67 | 24 archived desktop-note restorations stay deleted; 18 restores (5 implemented triplets + proposed desktop-update triplet) stay deleted; 18 old sidecars deleted after upstream archive moves; 2 note triplets content-merged to archived-target links with sidecars re-recorded; manifest re-sealed adding 1152 artifacts while keeping all 2,787 existing sealed note artifacts intact. |
| `packages/` | 29 | README/sidecar pairs merged (`packages`, `client`, `client/connection`, `experimental`, `frame-forwarding`); `web-app/package.json` dependency union; `prism-data/package.json` keeps Prism manifest with version `0.3.0-rc.2` (upstream `ui-brand-official` rename-detection artifact stays retired); 8 frame-forwarding desktop/Kit e2e restorations stay deleted; moved/sidecar conflicts resolved in place. |
| `scripts/` | 19 | 12 content conflicts reconciled (Prism CUA helper kept on new package paths with Windows helper verification adopted, generators/docs gates merged, upstream dependency-catalog retiral adopted, baseline/budget/project-doc-site expectations updated); 2 dependency-catalog records deleted; 5 workflow/CUA build-input restorations stay deleted. |
| Root files | 5 | `.gitignore` combines CUA path and Prism entries; `AGENTS.md` takes upstream condensation with Prism Tauri wording; `pnpm-lock.yaml` takes rc.2 lock and is reconciled by `pnpm install`; `tsconfig.base.json` combines Prism aliases with moved package paths; `tsconfig.host.json` takes upstream globs, keeps `jsx`, restores Prism-only references and drops missing Electron references plus `prism-team` test exclusion. |
| **Total** | **172** | **Every conflict path is accounted for.** |

All 57 proposed restorations (paths deleted on Prism and modified upstream) stay deleted: 9 upstream workflows, 25 Electron desktop/host/publisher/channel files, 5 workflow/CUA packaging scripts and 18 notes (5 implemented triplets + 1 proposed triplet). The 8 frame-forwarding Desktop/Kit e2e rename restorations and 24 archived desktop-note destinations stay deleted under the same Tauri rule.

The 178 automatic overlaps outside the conflict list were reviewed by subsystem and accepted upstream content where no Prism divergence applies; all 173 `PRISM-DIVERGENCE`-marked files from base remain in HEAD, and the 13 such files also changed by rc.2 retain their divergence. Overlap counts by top level:

| Top level | Paths |
|---|---:|
| `packages/` | 75 |
| `.agents/notes/implemented/` | 39 |
| `docs/` | 39 |
| `scripts/` | 14 |
| Root files | 7 |
| `apps/` | 4 |
| **Total** | **178** |

### S2.5 Verification record

| Check | Result |
|---|---|
| `pnpm run typecheck` | PASS 5/5 (final HEAD). |
| `pnpm run build` / `pnpm run build:check` | PASS 10/10 / 2/2. |
| `pnpm run test:docs` | PASS 22/22 final. |
| `pnpm run doc-sync` | 40 passed, 4 failed: `docs:build` and `tool-catalog` hit Windows esbuild temp `Access is denied` (same class recorded in rc.1 and reproduced on `8977ef7408`); `verify-persistence-changes` fails on the pre-existing forked `agent/inbox/spliced` chain, reproduced on `8977ef7408`; `verify-persistence-formats` was fixed after the run and now passes. |
| Script/unit suites | `cua-helper`, `release` publish/families, `project-doc-site`, `experimental-package-policy`, `check-workspace-constraints`, `verify-product-use` PASS after reconciling stale Prism identity/path expectations. |
| rc.2 package suites | `computer-use` 5 heavy files 252/252 serial; `ui-session-panel` 63/63; combined package run 2165 passed plus timeout reruns; `prism-meeting` client-page 3 failed/33 passed reproduced on `8977ef7408`. |
| Plugin suites | `prism-memory` 243/243 (new no-LLM mount test), `prism-guardrails` 244/244 incl. 4 built capability e2e, `prism-pocket` routes/admission 17/17 over real WebServer, `prism-search` 73/73 + build + smoke, `prism-team` 19/19, `prism-browser` typecheck PASS. |
| Runtime/profile/imports | `profile-mcp` 14/14, `cua-mcp.expected.e2e` 1/1, `session-import` cold-list title 1/1, web-app/profile combined 105/105 PASS; built imports of `prism-core/lib/types/commands.js` and `prism-team/lib/index.js` PASS; `PrismMemory` no-LLM test PASS. |
| Browser | `context-menus.e2e.ts` 36/36, `rail-search-expand.e2e.ts` 1/1, temporary activity-fold browser check 1/1 PASS. |
| Desktop | Runtime bundle PASS (win/x64, Node v24.24.0, 13 plugins, dshCli true); `smoke-bridge.mjs` OK; Windows NSIS installer `Prism Agent_0.2.3-alpha.2_x64-setup.exe` (141,165,915 bytes) plus `.sig` built, NSIS input budget PASS; artifacts retained outside the worktree. macOS builds and native signed CUA helper verification were not run on this Windows host. |
| Extra hygiene diagnostic | `pnpm run hygiene` 16 passed / 19 failed; untouched fork-baseline policy constraints were reproduced on `8977ef7408` (representative `constraints` failures); not claimed as passing and outside the required acceptance matrix. |

## [S3] Scope

- In scope — integrate the pinned rc.2 content, retain Prism behavior, reconcile dependencies, rebuild derived outputs and verify affected paths.
- Out of scope — merging into master, publishing, cleaning worktrees and unrelated dependency upgrades.

## Tasks

- [x] T1 Reconcile Prism rc.1 with master (done at `8977ef7408`).
- [x] T2 Rehearse the pinned rc.2 delta against the integrated base and record the conflict, overlap and restoration review plan (covers S2.1).
- [x] T3 Apply rc.2 content and reconcile implementation, desktop/release workflows, manifests and retained note history (covers S2.2, S2.4).
- [x] T4 Rebuild retained generated outputs, verify retired outputs and links, and run the verification matrix (covers S2.2, S2.3, S2.5).
- [x] T5 Obtain independent review of the diff and verification evidence and resolve findings (covers S4).

## [S4] Acceptance

- [x] Pinned upstream commit/tree, Prism ancestry and dispositions of all 172 conflicts, 57 restorations, 8 frame-forwarding restorations and 178 automatic overlaps are recorded; all existing archived note blobs are intact and dangling-reference checks pass.
- [x] Windows Tauri package, bridge smoke, browser checks and Pocket route checks are recorded; platform limits for macOS and signed helpers are stated.
- [x] Runtime and plugin results are recorded, including built imports, Browser client types, Memory without an LLM and imported Session title lookup.
- [x] Repository/generator checks and pre-existing failures reproduced on `8977ef7408` are recorded; critical independent review findings are resolved before delivery.

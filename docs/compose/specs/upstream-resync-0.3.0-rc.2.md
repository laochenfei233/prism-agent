---
feature: upstream-resync-0.3.0-rc.2
status: in-progress
updated: 2026-12-15
branch: resync/upstream-0.3.0-rc.2
worktree: .worktrees/upstream-resync-0.3.0-rc.2
base: 8977ef740848c7270fd812d4642e414981c6214a
upstream_base: bb6cdc38265d7e445b9ae6e18ff025cc918a9b87
upstream: 3c8592f5417a5cb74e52832ac656260f3a3b58ee
upstream_tree: 9b84a48b023148cdd088045346d0829b2f43b9cd
---

# Prism Agent upgrade to dsh-v0.3.0-rc.2

English | [中文](upstream-resync-0.3.0-rc.2.zh.md)

## Report

The rc.1 integration is on local master at `8977ef7408`. The pinned rc.2 delta contains 68 upstream commits and changes 4,112 files. A new merge rehearsal against the integrated base found the same 172 distinct conflict paths as the earlier rc.1 rehearsal. The working tree and index remain untouched by the rehearsal.

## [S1] Problem

Apply the upstream rc.2 fixes on top of the reconciled Prism rc.1 baseline. The result must retain independent Prism history, the Tauri desktop distribution, deployed Pocket access rules, and the search, menu, and context recovery behavior already on master.

## [S2] Design

### S2.1 Conflict survey

Git 2.55.0.windows.3 ran `git merge-tree --write-tree --name-only --merge-base=bb6cdc3826 8977ef7408 3c8592f541`. It returned exit 1 and 172 distinct conflict paths. The path set matches the rehearsal with `96fbc78eb5` as the Prism side.

| Location | Paths | Review focus |
|---|---:|---|
| `.agents` | 67 | 39 implemented, 25 archived, 3 proposed |
| `apps` | 31 | 26 under desktop, plus CLI, Web, desktop host and publisher |
| `packages` | 29 | 11 shared-texture, 8 Client, 10 other package paths |
| `scripts` | 19 | Helper staging, release, generators and their checks |
| `docs` | 12 | Retired outputs, live references and bilingual records |
| `.github` | 9 | Workflow changes and the checks they own |
| Root | 5 | Lockfile, TypeScript configs, ignore rules and repository instructions |

The rehearsal tree restores 57 paths deleted on the Prism side since upstream rc.1. All 57 occur in the conflict list. A separate comparison with rename detection disabled found 178 overlapping paths outside the conflict list where Prism modified or changed the type and upstream modified, changed the type or deleted the path. Review those overlaps and trace upstream additions that reference removed desktop entry points.

### S2.2 Integration order

Apply rc.2 as content with the three pinned revisions in frontmatter. Reproduce the rehearsal in the dedicated worktree and verify the resulting commit descends from the Prism base with upstream history kept separate. Record decisions against the conflict and overlap lists by subsystem. For each retained, adapted or deliberately omitted upstream change, record the reason at the smallest group of paths with the same decision.

Keep Tauri as the desktop shell, its existing runtime pins and update channels, and the Prism CLI dependencies restored at rc.1. Review manifests, package exports, TypeScript references and runtime staging together. Adapt shared Computer Use changes where the Prism host can use them, including the built-in settings and `cua-mcp` profile. Keep Electron-only build, signing, publisher and workflow code out of the Tauri build. Review every proposed restoration against this rule.

Keep existing archived note blobs intact. Resolve upstream note moves against this rule, and record any historical paths that require an explicit exception. For live docs and derived files, follow the final rc.2 tree and surviving Prism references. Upstream retires the committed module graph, event producer/consumer pages, graph atlas, dependency catalog and CLI composition page. It retains CLI help. Rebuild outputs still owned by generators, repair links to retired pages and re-record affected bilingual pairs.

### S2.3 Behavior and verification

| Area | Required evidence |
|---|---|
| Desktop | Build the Windows Tauri package and run the bridge smoke. Verify staged runtime pins and update-channel metadata. Record macOS and signing coverage with the platform, command and observed result. |
| Web and Pocket | Run browser checks for search, context-menu placement and focus return, and expanding a session activity group while other groups stay folded. Use the real Pocket webserver to verify anonymous asset, pairing and callback routes alongside the existing protection on private routes. |
| Runtime and plugins | Boot legacy `agents` and `cua-mcp` profiles through the Loader. Verify Computer Use settings, context recovery with Guardrails, and built imports for Prism Core commands and Prism Team. Cover Browser client types, Memory without an LLM and imported Session title lookup. |
| Repository | Check manifests, lockfile, catalogs and bilingual pairs. Run focused plugin tests, typecheck, build, documentation checks and whitespace validation. Compare failures with `8977ef7408` under the same command, toolchain and relevant inputs before classifying them as pre-existing. |

Use a supported Node version and the pinned pnpm. Record commands, results and skips per area. Build and smoke the installed artifacts wherever package exports or profile loading changed. Missing signing credentials or platform access remains an explicit acceptance gap with the verification still needed.

## [S3] Scope

- In scope after design approval — integrate the pinned rc.2 content, preserve Prism behavior, reconcile dependencies, and verify the affected paths.
- Out of scope — merging into master, publishing, cleaning worktrees and unrelated dependency upgrades.

## Tasks

- [x] T1 Reconcile Prism rc.1 with master (done at `8977ef7408`).
- [x] T2 Rehearse the pinned rc.2 delta against the integrated base and record the conflict, overlap and restoration review plan (depends: T1, covers: S2.1).
- [ ] T3 Apply rc.2 content and reconcile implementation, desktop and release workflows, manifests, and retained note history (depends: T2 and design approval, covers: S2.2).
- [ ] T4 Rebuild retained generated outputs, verify retired outputs and links, and run the verification matrix (depends: T3, covers: S2.2 and S2.3).
- [ ] T5 Obtain independent review of the diff and verification evidence, resolve critical findings, and record platform limits (depends: T4).

## [S4] Acceptance

- [ ] Verify pinned upstream commit and tree, Prism ancestry, and the disposition of every rehearsal conflict and proposed restoration. Review the automatic overlaps and check the resulting tree for dangling references to removed entry points.
- [ ] Produce Windows Tauri package and bridge evidence, plus passing browser and Pocket checks from S2.3. Confirm existing archived notes retain their original blobs.
- [ ] Record runtime and plugin results from S2.3, including built import outcomes and actual platform coverage for signed helpers.
- [ ] Record repository and generator checks, reproduce any claimed baseline failure, and resolve critical independent review findings before marking the spec delivered.

---
feature: desktop-packaging-robustness
status: delivered
updated: 2026-12-06
branch: feat/desktop-packaging-robustness
commits: 44cc706959..fa340ed729
---

# Desktop Packaging Robustness (hermetic cache + NSIS MAX_PATH)

English | [中文](desktop-packaging-robustness.zh.md)

## Report

**What was built** — Desktop packaging no longer depends on writes outside the repository, and the Windows installer build is immune to path length. `bundle:runtime` keeps the bundled npm's download cache, the pnpm bootstrap prefix, the Node distribution archive, and the terminal-inspector download in the gitignored `apps/desktop/.packaging/`, and writes nothing into `runtime/` (the `.tmp` start-cleanup is gone; the runtime tree stays clean by construction). A new `apps/desktop/scripts/build-desktop.mjs`, wired as the apps/desktop `build` script, stages `runtime/` through a `C:\p-rt` junction with a Tauri config overlay (`{"../runtime": null, "C:/p-rt": "runtime"}` — the null removes the base entry under tauri's deep-merge rules), removes both afterwards, treats the keyless updater-signing failure as the documented outcome when a fresh installer exists, and fails the build when any NSIS input exceeds 240 characters. The bundler also prunes the inspector's `lib/devtools/**/*.md` description models (240 files) from the deploy closure.

**Verification** — `npm_config_cache` pointed at a write-denied directory during `bundle:runtime`: exit 0, probe stayed empty, `_cacache` appeared under `.packaging/npm-cache`, `runtime/` held no `.tmp`/`_logs`/npm-cache residue. The deployed closure's own `dsh web` booted and served on 127.0.0.1:38099 with zero inspector/devtools mentions in the boot log. `npm run build` produced `Prism Agent_0.2.3-alpha.2_x64-setup.exe` (162 MB) with the in-script gate reporting `1 NSIS script(s) within 240-character inputs`; the longest generated NSIS input measures 160 characters (was exactly 260). Two consecutive `bundle:runtime` + `build` cycles exited 0. The read-only-cache criterion was exercised via the environment substitution rather than ACL-ing the user's real cache — the bundled npm's `--cache` flag overrides `npm_config_cache`, so the proof is equivalent without touching the user's machine.

**Journey log** — The spec's overlay design assumed tauri merges a config overlay over the base resources map; tauri-cli 2.12.6 deep-merges object maps instead, so the first junction build failed on the original `..\runtime` paths (21,824 File lines of each prefix in `installer.nsi`). A null-valued overlay key removes the base entry; that is the fix. — Handling the keyless signing exit by matching the error message never fired (`stdio: 'inherit'` keeps tauri output out of the thrown error); detecting a fresh installer exe under `bundle/nsis` is the robust equivalent, because only a completed bundle leaves one. — The boot gate surfaced three pre-existing failures unrelated to the prune (mcp-manager node-internal ESM race on `path-key`; spill-local `EPERM mkdtemp` into `%TEMP%`, which independently confirms S1's environment interception; prism-team importing a `dsh-commands` subpath the closure's export map lacks). — The manifest stages 13 bundles on the current tree: `prism-meeting` and `prism-wiki` are standalone packages without `tsdown.config.ts` and are skipped with a WARN by design; the spec's "15" reflected the authoring session's checkout. — Review round: `runTauri` routed through `cmd.exe` unconditionally, breaking the documented non-Windows passthrough; it is now platform-conditional, and the staging step's pre-clean migrates runtime-tree residue the pre-change bundler could leave.

## [S1] Problem

Two deterministic Windows packaging failures block `npm run bundle:runtime` and `npm run build` on the current dependency tree:

1. **Bundled-npm cache writes fail with EPERM.** `deployDsh` bootstraps `pnpm@11.7.0` through the bundled npm (`execFileSync(nodeExe, [npmCli, 'install', ..., '--prefix', scratch, 'pnpm@11.7.0'])`, `apps/desktop/scripts/bundle-runtime.mjs:288`). That npm process cannot write any download cache: `EPERM: operation not permitted, mkdir '<cache>\_cacache\tmp'` and `EPERM ... _logs`, for the default user cache AND for a freshly created Temp dir, while (a) the very same `runtime/node/node.exe` performs the identical `mkdirSync` successfully when invoked directly and (b) the user-level npm completes the same install into the same prefix in 9s. The interception is environmental (AV / restricted-process tree writing into the user/Temp tree), so the pipeline must not *depend* on writes outside the workspace. A secondary hazard: pointing the cache into `runtime/.tmp` stops the EPERM but leaks npm debug logs into the packaged tree, where makensis then fails on a `_logs/*-debug-0.log` file.

2. **makensis fails at MAX_PATH on a flattened runtime file.** `tauri build`'s NSIS step dies deterministically with `File: failed opening file "...\src-tauri\..\runtime\prism\node_modules\@deepseek-ai\dsh-experimental-inspector\lib\devtools\models\issues_manager\descriptions\selectElementAccessibilityInteractiveContentAttributesSelectDescendant.md"` (`Error in script ... installer.nsi`). The resources declaration `{ "../runtime": "runtime" }` (`apps/desktop/src-tauri/tauri.conf.json:66`) renders every NSIS input path as `src-tauri\..\runtime\...`; that prefix plus the flattened closure puts the deepest file at **exactly 260 characters**, and makensis opens inputs without `\\?\`, so MAX_PATH kills it. `flattenNodeModules` now flattens 3136 packages, and any future deeper dependency breaks the installer again. File attributes are normal; the failure is purely path length.

Cosmetic confusion worth one docs line: with the updater plugin configured, `npm run build` ends in `A public key has been found, but no private key` after NSIS has already succeeded — the installer is valid; only updater `.sig` artifacts are missing without `TAURI_SIGNING_PRIVATE_KEY`.

## [S2] Design

### S2.1 Hermetic packaging scratch (`apps/desktop/.packaging/`)

- One repo-internal, gitignored scratch root: `apps/desktop/.packaging/`. Everything bundling writes lands here: the npm download cache (`npm-cache/`), the pnpm bootstrap scratch prefix (`pnpm-prefix/`), the Node distribution archive (`node-archive/`), and the terminal-inspector tarball scratch. The last two went beyond the originally named pair for the same leak-class reason: a failed run must not leave bundling residue inside `runtime/`.
- `deployDsh` passes an explicit `--cache <packaging>/npm-cache` to the bundled npm bootstrap and keeps the scratch prefix at `<packaging>/pnpm-prefix` across runs (the cached tarball makes later bootstrap runs offline-capable).
- The `rmSync(runtime/.tmp)` start-cleanup is gone: the runtime tree contains nothing bundling-generated, so NSIS input stays clean by construction.
- Deliberately NOT chosen: caching into Temp (intercepted, fails today) or into `runtime/` (pollutes the NSIS input tree, verified failure).

### S2.2 Short-path staging for makensis (script-managed junction + config overlay)

- The apps/desktop `build` script now runs `apps/desktop/scripts/build-desktop.mjs`, which on Windows:
  1. removes any leftover junction or overlay from a crashed run, plus the runtime-tree residue older bundler versions could leave (`runtime/.tmp`, `runtime/.wti.tar.gz`, `runtime/plugins/.wti-tmp`) — without this, a checkout that failed under the pre-change script re-packages that residue;
  2. creates a root-of-drive junction — `mklink /J C:\p-rt <repo>\apps\desktop\runtime` (junctions need no admin) and verifies it resolves;
  3. writes the Tauri config overlay `src-tauri/tauri.bundle.conf.json` as `{ "bundle": { "resources": { "../runtime": null, "C:/p-rt": "runtime" } } }`;
  4. runs `tauri build --config src-tauri/tauri.bundle.conf.json`;
  5. deletes the junction and the overlay in a `finally` block.
- The `../runtime: null` entry is required: tauri-cli 2.12.6 deep-merges overlay object maps, so a bare junction entry leaves the long `..\runtime` inputs in the NSIS script alongside the junction ones (verified: 21,824 File lines of each prefix); under tauri's merge rules a null-valued key removes the base entry.
- Keyless updater signing: when the tauri CLI exits non-zero but a fresh installer exists under `bundle/nsis`, the run reports the documented keyless-signing outcome and continues; any earlier failure (cargo, makensis) leaves no installer behind and rethrows. The key is only required for the updater `.sig`/manifest artifacts.
- Path budget gate: after bundling, the script scans every NSIS script this run wrote and fails when any quoted `File` input exceeds 240 characters (both the `/oname=` destination and the source path); a run that wrote none fails loudly.
- Measured effect: the longest NSIS input drops from exactly 260 to 160 characters (~100 characters of headroom for future dependency growth).
- Platform guard: the junction path is Windows-only; on macOS/Linux the overlay step is skipped and `tauri build` runs unchanged (no MAX_PATH there).
- Belt-and-braces (S2.2b), delivered: the bundler prunes `dsh-experimental-inspector`'s `lib/devtools/**/*.md` description models — 240 files, the MAX_PATH drivers — from the deploy closure after the flatten and patch passes. Boot gate passed: the deployed closure's `dsh web` boots with zero inspector/devtools mentions in the log.

### S2.3 Docs note for updater signing

One paragraph in the packaging docs: NSIS output is valid without `TAURI_SIGNING_PRIVATE_KEY`; the key is only required for the updater `.sig`/manifest artifacts. Shipped in `apps/desktop/README.md` / `README.zh.md` together with the junction-staging flow.

## [S3] Scope

- In scope: `apps/desktop/scripts/bundle-runtime.mjs`, the `build` script wiring in `apps/desktop/package.json`, the new `apps/desktop/scripts/build-desktop.mjs`, root `.gitignore`, the overlay/junction lifecycle, packaging docs.
- Out of scope: CI workflow definitions (the release workflow bundles through tauri-action, unaffected), macOS/Linux bundling (no MAX_PATH there), prism core/runtime code, the updater key management itself.

## Tasks

- [x] T1: add `.packaging/` scratch root + `.gitignore` entry + shared path constant (depends: none)
- [x] T2: move deployDsh npm cache + pnpm scratch prefix into the scratch root; remove the `runtime/.tmp` cleanup (depends: T1)
- [x] T3: pre-bundle junction + overlay lifecycle; wire `build` to run it and clean up afterwards (depends: none)
- [x] T4: prune inspector devtools assets from the deploy closure behind a boot-verification gate (depends: none)
- [x] T5: packaging docs note for `TAURI_SIGNING_PRIVATE_KEY` (depends: none)
- [x] T6: full verification pass per S4 (depends: T2, T3, T4)

## [S4] Acceptance

- [x] With an unwritable cache configured for the bundled npm (read-only directory substituted for the user cache via `npm_config_cache`), `npm run bundle:runtime` exits 0, the probe stays empty, and nothing is written outside the repo and the junction target.
- [x] `npm run build` produces `Prism Agent_0.2.3-alpha.2_x64-setup.exe` on the current dependency tree; the generated `installer.nsi` contains no resource path longer than 240 characters (in-script gate; longest measured: 160).
- [x] After bundling, `runtime/` contains no `.tmp`, `_logs`, or npm-cache artifacts.
- [x] The deployed closure boots: `dsh web` starts and serves, the pruned inspector assets cause no boot error; the manifest stages every buildable local plugin bundle including `prism-hachimodock` (13 on the current tree — `prism-meeting` and `prism-wiki` are standalone packages the bundler skips by design). Full installed-app first-launch seeding stays a manual install-machine step, as before.
- [x] Two consecutive `bundle:runtime` + `build` cycles both succeeded (scratch-reuse path).

## Verified facts (session evidence, 2026-12-05)

- `EPERM mkdir '<cache>\_cacache\tmp'` reproduces for the bundled npm against both the default cache and a fresh Temp cache; direct `mkdirSync` via `runtime/node/node.exe` into the same tree succeeds; user-level npm installs `pnpm@11.7.0` into the scratch prefix in 9s.
- Moving the npm cache into the repo workspace (`runtime/.tmp/npm-cache-ws` at the time) unblocked the bundled npm: `bundle:runtime` completed with all local plugins staged (manifest lists `prism-hachimodock`).
- Leaving that cache under `runtime/.tmp` made makensis fail opening a packaged `_logs` debug file — scratch must live outside `runtime/`.
- makensis path for the offending file measures exactly 260 characters; junction `C:\p-rt` + resources overlay produced the installer (`Finished 1 bundle`, 162 MB) before the updater-signing step failed for the missing private key. The authoring session did not exercise the merged-config semantics; implementation found the overlay unions by default and needs the `../runtime: null` entry (see S2.2).

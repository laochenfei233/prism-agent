---
feature: master-gate-reds-2
status: designed
updated: 2026-12-15
branch: fix/master-gate-reds-2 (worktree .worktrees/master-gate-reds-2)
base: 72abba1540
commits: null
---

# Repair the stale link-target unit test and the documentation gates on master

English | [中文](master-gate-reds-2.zh.md)

## Report

Design draft. Return the stale link-target unit test and three documentation gates (markdown links, translation pairing, module-graph freshness) to green without changing product behavior.

## [S1] Problem

- Four `markdown-file-links` failures: the upstream sync commit `65bf643996` overwrote the test with the upstream copy, dropping the fork's expectation that url menu targets carry the link's visible text. The `web` link's target is now `{ kind: 'url', url, text: 'web' }`.
- Two layers of translation-pairing gaps: the `context-recovery-map` spec and `prism-browser` README landed without `.i18n.yaml` records; once those exist, the checker surfaces the divergence they masked — the `ui-settings-models` README was edited per language by different commits (English gained the `settings.models.tab` seat sentence, Chinese renamed the preview notice to the welcome notice), and the `prism-team` Chinese table of contents links to a Chinese anchor `#能力` although the repository convention gives in-page links English slugs.
- `module-graph.md` and `.zh.md`: the committed generated reference is stale and still references the retired `packages/client/ui-brand-official`. An untracked leftover directory of the same name masks the broken link in the main checkout; a clean checkout (new worktree, CI) fails.

## [S2] Design

### S2.1 Align the test expectation with the current contract

The url target expectation in `markdown-file-links.client.spec.tsx` gains `text: 'web'`, matching the visible text the renderer passes. Image targets carry no text and stay unchanged.

### S2.2 Pairing records and bilingual alignment

Write the pairing records for `context-recovery-map.md` and `prism-browser/README.md`. Bring the `ui-settings-models` README to one set of facts in both languages: English adopts the welcome-notice wording if it still names the old preview notice, and Chinese gains a translation of the `settings.models.tab` seat sentence; the `prism-team` Chinese table of contents switches its in-page anchors to English slugs. Re-record all three pairs with `verify-translation-pairing --write`.

### S2.3 Regenerate the module graph

Run `pnpm run gen-module-graph` for both language files: it drops the retired package's node and edges and catches up the content the sync commits left out. Commit the generated files.

## [S3] Scope

- Include the repairs above and their gate re-runs.
- Exclude deleting the untracked `ui-brand-official` leftover directory in the main checkout (the user decides), the README pairing warning under the `apps/desktop/src-tauri/target` build output, and any product behavior.

## Tasks

- [ ] T1 Fix the url target expectation and run the spec. No dependencies.
- [ ] T2 Regenerate the module graph and pass `verify-module-graph`. No dependencies.
- [ ] T3 Write the two records, align the ui-settings-models pair, fix the prism-team anchors, and re-record. No dependencies.
- [ ] T4 Run `verify-md-links`, `verify-translation-pairing`, and `test:docs`, then commit. Depends on T1–T3.

## [S4] Acceptance

- [ ] `markdown-file-links.client.spec.tsx` passes 107/107.
- [ ] `pnpm run verify-module-graph` exits 0; neither module-graph file references `ui-brand-official`.
- [ ] `pnpm run verify-translation-pairing` exits 0 corpus-wide inside the worktree.
- [ ] `pnpm run verify-md-links` and `pnpm run test:docs` exit 0.

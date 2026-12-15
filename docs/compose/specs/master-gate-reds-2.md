---
feature: master-gate-reds-2
status: delivered
updated: 2026-12-15
branch: fix/master-gate-reds-2 (worktree .worktrees/master-gate-reds-2)
base: 72abba1540
commits: 72abba1540..cad1ace00f
---

# Repair the stale link-target unit test and the documentation gates on master

English | [中文](master-gate-reds-2.zh.md)

## Report

**What was built** — The `markdown-file-links` unit test again expects the fork's url menu target with the link's visible text (`text: 'web'`), undoing the upstream sync's overwrite. The translation-pairing corpus is whole: records exist for `context-recovery-map`, `prism-browser`'s plugin README, `ui-open-in-app`, `apps/desktop`, the root README, both reminder specs, `prism-autonomy`, and the two previously counterpart-less specs — `pocket-bot-upgrade` gained an English source beside its Chinese content, and `prism-browser` gained a full Chinese counterpart. The drifted pairs are reconciled: `ui-settings-models` Chinese carries the `settings.models.tab` seat sentence, `prism-autonomy` Chinese shows the `AutonomyConfig` interface block, the reminder specs dropped their duplicated language-switcher lines, the root README's Chinese alt text says welcome notice, and `prism-team`'s Chinese table of contents links English slugs backed by explicit `<a id>` anchors.

**What was built (continued)** — The cordis catalog generator classifies the eleven `prism-wiki` service types under the package README owner (plus a wrapped pre-existing long comment), so it runs again; the regenerated `prism-core` and `wiki` subsystem pages (both languages) and the `tool-cordis` API catalog drop the retired `ui-brand-official` references, and `module-graph.md`/`.zh.md` no longer link the retired package.

**Verification** — `pnpm vitest run packages/client/ui-primitives/tests/markdown-file-links.client.spec.tsx`: 107/107. `pnpm run gen-module-graph` then `pnpm run verify-module-graph`: up to date. `pnpm run verify-translation-pairing`: corpus-wide exit 0. `pnpm run verify-md-links`: exit 0. `pnpm run test:docs`: 21 passed, 0 failed. `pnpm exec oxlint scripts/gen-cordis-catalog.ts`: 0 errors. The gates were each rerun after the last edit to the files they check.

**Journey log** —
- The pairing gate reports one layer at a time: fixing the two named sidecar gaps unmasked six more drifted or unrecorded pairs and two specs without counterparts; only the corpus-level exit-0 run proves the end state.
- Two gates disagree on in-page anchors — pairing parity wants English slugs in the Chinese documents, `verify-md-links` wants the anchor to exist. The repository's resolution is an explicit `<a id="english-slug"></a>` element above each Chinese heading; blind line-numbered insertion into a shifting file corrupts paragraphs and splits tables, so text-matched insertion is the safe form.
- The cordis catalog generator's type-link coverage refuses to run while fork service types are unclassified; the eleven `prism-wiki` types needed owner exemptions before the subsystem pages could regenerate.
- `English | [中文]` appearing twice in a spec head means one duplicated switcher survives as a compared link — dedupe before recording.

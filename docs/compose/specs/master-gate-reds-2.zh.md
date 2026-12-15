---
feature: master-gate-reds-2
status: designed
updated: 2026-12-15
branch: fix/master-gate-reds-2 (worktree .worktrees/master-gate-reds-2)
base: 72abba1540
commits: null
---

# 修复 master 的链接目标单测与文档门禁

[English](master-gate-reds-2.md) | 中文

## 报告

设计稿。让 master 上过时的链接目标单测和三类文档门禁（markdown 链接、翻译配对、module-graph 新鲜度）回到绿色，不改变任何产品行为。

## [S1] 问题

- `markdown-file-links` 规格 4 个失败：上游同步提交 `65bf643996` 用上游版本覆盖了测试文件，冲掉了 fork 给 url 菜单目标传递可见文字的期望。链接 `web` 的目标现在是 `{ kind: 'url', url, text: 'web' }`。
- 翻译配对缺口两层：`context-recovery-map` 规格与 `prism-browser` README 落地时没有写 `.i18n.yaml` 记录；补上记录后，检查器继续暴露被它挡住的既有分叉——`ui-settings-models` README 的两种语言各自被不同提交单独修改（英文新增 `settings.models.tab` 席位句，中文把"预览版说明"改为"欢迎说明"），互缺对方的更新；`prism-team` 中文目录用了中文锚点 `#能力`，而仓库约定中文页内链接使用英文 slug。
- `module-graph.md` 与 `.zh.md`：提交的生成文件过期，仍引用已退役的 `packages/client/ui-brand-official`。主检出一个未跟踪的同名残留目录掩盖了坏链接，干净检出（新工作树、CI）会失败。

## [S2] 设计

### S2.1 测试期望对齐当前契约

`markdown-file-links.client.spec.tsx` 的 url 目标期望补上 `text: 'web'`，与渲染层传递的可见文字一致。图片目标不带文字，保持不变。

### S2.2 配对记录与双语对齐

为 `context-recovery-map.md` 和 `prism-browser/README.md` 写入配对记录。`ui-settings-models` README 把两种语言对齐到同一组事实：英文补上欢迎说明的新措辞（若仍是旧称），中文补上 `settings.models.tab` 席位句的翻译；`prism-team` 中文目录的页内锚点改为英文 slug。改动后用 `verify-translation-pairing --write` 重录三对。

### S2.3 重生成 module-graph

运行 `pnpm run gen-module-graph` 产出中英两份：移除退役包的节点与连线，并补齐同步提交遗漏的漂移内容。生成文件直接提交。

## [S3] 范围

- 包含上述修复和门禁复验。
- 排除：删除主检出里未跟踪的 `ui-brand-official` 残留目录（由用户决定）、`apps/desktop/src-tauri/target` 构建产物中的 README 配对告警、其他产品行为。

## 任务

- [ ] T1 修复 url 目标期望并运行该规格。无依赖。
- [ ] T2 重生成 module-graph 并通过 `verify-module-graph`。无依赖。
- [ ] T3 写入两对记录、对齐 ui-settings-models 双语、修 prism-team 锚点并重录。无依赖。
- [ ] T4 运行 `verify-md-links`、`verify-translation-pairing`、`test:docs`，提交。依赖 T1–T3。

## [S4] 验收

- [ ] `markdown-file-links.client.spec.tsx` 107/107 通过。
- [ ] `pnpm run verify-module-graph` 退出码 0；两份 module-graph 不再引用 `ui-brand-official`。
- [ ] 工作树内 `pnpm run verify-translation-pairing` 语料级退出码 0。
- [ ] `pnpm run verify-md-links` 与 `pnpm run test:docs` 退出码 0。

---
feature: master-gate-reds-2
status: delivered
updated: 2026-12-15
branch: fix/master-gate-reds-2 (worktree .worktrees/master-gate-reds-2)
base: 72abba1540
commits: 72abba1540..cad1ace00f
---

# 修复 master 的链接目标单测与文档门禁

[English](master-gate-reds-2.md) | 中文

## 报告

**构建内容** — `markdown-file-links` 单测恢复 fork 对 url 菜单目标携带链接可见文字（`text: 'web'`）的期望，撤销上游同步的覆盖。翻译配对语料恢复完整：`context-recovery-map`、`prism-browser` 插件 README、`ui-open-in-app`、`apps/desktop`、根 README、两份提醒 spec、`prism-autonomy`，以及此前没有对手方的两份 spec——`pocket-bot-upgrade` 在中文内容之外补写了英文源，`prism-browser` 补写了完整中文对。分叉的对已对齐：`ui-settings-models` 中文补上 `settings.models.tab` 席位句，`prism-autonomy` 中文改用 `AutonomyConfig` 接口代码块，两份提醒 spec 去掉重复的语言切换行，根 README 的中文 alt 文案改为欢迎说明，`prism-team` 中文目录链接英文 slug 并由显式 `<a id>` 锚点支撑。

**构建内容（续）** — cordis 目录生成器把 `prism-wiki` 的 11 个服务类型归类到包 README 拥有者（顺带换行一个既有超长注释），得以重新运行；重生成的 `prism-core` 与 `wiki` 子系统页（双语）与 `tool-cordis` API 目录移除了已退役包的引用，`module-graph.md`/`.zh.md` 不再链接已退役的包。

**验证** — `pnpm vitest run packages/client/ui-primitives/tests/markdown-file-links.client.spec.tsx`：107/107。`pnpm run gen-module-graph` 后 `pnpm run verify-module-graph`：已是最新。`pnpm run verify-translation-pairing`：语料级退出码 0。`pnpm run verify-md-links`：退出码 0。`pnpm run test:docs`：21 通过、0 失败。`pnpm exec oxlint scripts/gen-cordis-catalog.ts`：0 错误。每个门禁都在其检查文件的最后一次编辑后复跑。

**历程记录** —
- 配对门禁逐层报告：修掉点名的两个 sidecar 缺口后，又暴露六对漂移或未重录的文件和两份没有对手方的 spec；只有语料级 exit-0 的运行才能证明最终状态。
- 两道门禁对页内锚点的要求不同——配对对齐要求中文文档用英文 slug，`verify-md-links` 要求锚点存在。仓库的解法是在每个中文标题上方放显式 `<a id="english-slug"></a>` 元素；对行号漂移的文件按行号盲插会破坏段落、拆散表格，按文本匹配插入才是安全形式。
- cordis 目录生成器的类型链接覆盖检查在 fork 服务类型未归类时拒绝运行；`prism-wiki` 的 11 个类型先补上拥有者豁免，子系统页才能重生成。
- spec 头部出现两次 `English | [中文]` 意味着有一行重复的切换器会进入链接比对——录制前先去重。

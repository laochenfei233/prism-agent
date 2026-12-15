---
feature: menu-trigger-placement
status: delivered
updated: 2026-12-15
branch: fix/menu-trigger-placement
worktree: .worktrees/menu-trigger-placement
base: 2fe397d030
commits: 2fe397d030..42c574d820
---

# 省略号菜单定位与侧栏菜单回归测试

[English](menu-trigger-placement.md) | 中文

## 报告

**构建内容** — 共享省略号按钮的弹窗现在以按钮元素本身为锚：卡片在上方或下方按触发框留出 4px 间距，异步操作到达时保持方向，视口缩放时重新拟合，任何一侧都不遮挡按钮，因此再次点击可以关闭菜单而不会误选被遮挡的操作。指针和键盘上下文菜单保留原有的按点定位，并且真正落在指针处：删除了 `ContextMenu` 包装器过时的 `display: contents` 类——它压制了锚点 span 的布局盒，使 CSS anchor 解析失败并回退到视口右下角。

**构建内容（续）** — 侧栏浏览器测试现在区分每个入口：会话菜单钉住 12 项操作和 4 条分隔线并校验完整顺序快照；工作区行在两个不同指针位置验证 7 项项目菜单和逐次坐标对齐，省略号保留 3 项注册表菜单；跨窗口快捷键用例独立运行，`afterEach` 的 Escape 防止失败用例的遗留菜单遮挡后续用例。触发元素引用在关闭渐隐结束后释放，弹窗在 dismiss 与 replace 渐隐期间保持锚定。

**验证** — `pnpm vitest run --config vitest.web.config.ts apps/web/tests/context-menus.e2e.ts --project web`：退出码 0，最终代码树 33/33 通过（全部用例 × MacIntel/Win32/Linux x86_64，无跳过、强制点击、固定等待或放宽超时）。`pnpm vitest run packages/client/ui-workspace/tests/ packages/client/ui-primitives/tests/`：2780/2785；4 个 `markdown-file-links` 失败在 master 2fe397d030 上原样复现（既有问题，已单独验证），`atoms` 在其"决策读取一次"契约更新后 62/62 通过。菜单相关单测与 ui-context-menu：111/111。`pnpm run typecheck`、`pnpm run build:check`、`pnpm run build:artifacts` 全部退出码 0；改动包的 oxlint 0 错误。`verify-translation-pairing` 记录了规格与两对 README；语料级配对与 `verify-md-links` 失败（`context-recovery-map.i18n.yaml`、`prism-browser/README.i18n.yaml`、`module-graph.md` 指向已退役的 `ui-brand-official`）在基线提交上复现，不属于本次变更。

**历程记录** —
- 工作区"双菜单竞态"是一次误诊：Rows.tsx 有意为次按提供完整项目菜单、为省略号提供共享注册表菜单；真正的缺陷是按点卡片落在视口角落。
- `ContextMenu.module.css` 的 `display: contents` 早于按点锚 span 改为 `position: fixed`；保留它会杀死锚点盒，CSS anchor 失败表现为右下角内边距——只有坐标断言能发现它。
- 在 `cancelOpening` 中清空触发元素 observable 会在渐隐中丢锚（effect 清理函数会移除 `anchor-name`）；改为在关闭计时器释放引用，dismiss 与 replace 渐隐保持锚定。
- 在读取它的重置 effect 之后声明 `externalAnchor` 触发 TDZ ReferenceError；被依赖数组引用的 hook 必须先声明。
- jsdom 零矩形让下方总是放得下，元素模式接线测试需要打桩 `DOMRect` 并在缩放时翻转才能区分决策；Playwright `boundingBox()` 返回 `{x, y, width, height}` 而没有 `top`/`bottom`。

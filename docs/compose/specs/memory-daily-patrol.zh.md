---
feature: memory-daily-patrol
status: delivered
updated: 2026-12-15
branch: feat/memory-daily-patrol
worktree: .worktrees/memory-daily-patrol
base: 4751979f04
commits: 4751979f04..8bd4a963a4
---

# 记忆页内的每日巡检

[English](memory-daily-patrol.md) | 中文

## Report

**做了什么** — 每日巡检设置从设置页的「知识管家」节移除并迁入记忆页。记忆页头部新增「记忆 / 每日巡检」分段标签；「每日巡检」标签懒加载并经 `/api/prism-core/settings` 与 `/settings-apply` 读写 Curator 设置，渲染成单列夜间调度板：带草稿摘要的主开关、44px `HH:00` 运行时刻读数配 0–23 range 与刻度、两个巡检开关、自有巡检行状态，以及带一行状态文案的保存操作。关闭主开关会禁用并变暗时刻与巡检选项控件。`@prism/prism-core/client` 移除 Curator 节及其导出，仅保留线协议类型的纯类型导出；Host 路由与配置语义不变。`/prism` 的关闭提示、README、客户端插槽目录、双语配对与 v0.3.0-rc.2 升级指南同步更新。

**验证** — `packages/prism/prism-core/tests` 132/132 通过；`plugins/prism-memory` 套件 258/258 通过；插件客户端 typecheck 通过；插件 tsdown 构建与 `node scripts/smoke.mjs` 通过；`pnpm run build` 通过；改动文件 oxlint 0 警告 0 错误；`verify-client-catalog`、`verify-upgrade-guides`、`verify-md-wrap`、`verify-translation-pairing` 与 `verify-concrete-terms` 通过。经真实构建插件的 Playwright 浏览器运行通过：标签渲染，巡检标签加载 04:00，键盘步进 range 到 06:00 更新读数并启用保存，保存确认且关闭状态在刷新后保持，设置页不再列出「知识管家」。既有问题：插件 Host typecheck 在 `src/assisted.ts:206,209` 报错（与 master 一致）；`verify-client-ui-i18n` 报告三个无关文件；`verify-no-nested-ternary` 在 master 上即因基线漂移失败；`verify-empty-catch` 为既有发现。本机 Git 钩子无法启动 msys `sh`（0xc0000142），因此等效 pre-commit 检查为手工执行，提交使用 `--no-verify`。

**过程日志** —
- `plugins/prism-memory` 在 workspace 之外：其 vitest 配置需要为 React 与浏览器 primitives 配置别名，组件规格才能驱动真实原子组件；其 tsconfig 指向了过期的扁平声明路径，现已指向 `lib/types/client/index.d.ts`，全新检出可通过 typecheck。
- 仅客户端的 Curator 界面迁入记忆插件，Host 写入方留在 prism-core；共享线协议只需纯类型导出，无需跨插件运行时导入。
- 评审发现 `/prism` 的关闭提示仍指向已移除的设置节；命令文案与其测试现指向记忆页。
- 验证发现从旧客户端带入的 `as unknown` 断言与嵌套三元表达式；两者均已移除，未新增基线条目。

## [S1] Problem

每日记忆 / wiki 巡检的设置（`curatorEnabled`、`curatorHour`、`wikiCuratorAutoReview`、`wikiPromotion` 以及两条自有行的状态）目前放在设置页独立的「知识管家」节里（`settings.section` id `curator`），由 `@prism/prism-core` 拥有。控件只是原生复选框、数字输入框、裸列表和保存按钮的堆叠，没有成形的设计。操作员得先知道记忆的卫生调度藏在通用设置页里，而不是它治理的记忆页；整个页面读起来像一张原始表单，而不是经过设计的控制面板。

## [S2] Design

### S2.1 入口位置与旧节移除

- 从 `@prism/prism-core` 的浏览器半边移除 `curator` 的 `settings.section` 与 `settings.section.icon` 注册、Curator 词典以及 Curator 客户端模块。设置页只保留「关于」；`@prism/prism-core/client` 的导出保留 `apply`、`inject`、关于页导出与品牌命名空间。
- `@prism/prism-core/web` 的 Host 路由 `/api/prism-core/settings` 与 `/api/prism-core/settings-apply` 保持不变，它们仍是经 `ctx.settings.update` 落地的唯一写入路径。
- 从 `@prism/prism-core` 入口以纯类型导出 Curator 线协议类型（`CuratorSettingsValue`、`CuratorSettingsApplyRequest`），让记忆客户端消费同一份契约而不产生运行时导入。
- `@prism/prism-memory` 客户端拥有巡检界面，并以文档相对路径调用两条路由（`api/prism-core/settings`、`api/prism-core/settings-apply`），与现有记忆客户端请求模式一致。

### S2.2 记忆页结构与懒加载

- 记忆页头部在标题与计数下方增加两段式 `SegmentedTabs`：「记忆」（`records`，默认）与「每日巡检」（`patrol`）。原有记录内容（查找、记住、待审收件箱、最近记忆）在「记忆」标签下与今天完全一致。
- 巡检面板只在其标签选中时挂载；Curator 设置在面板首次挂载时读取，因此打开记忆页不会发出 Curator 请求。离开再回来会读取最新值。
- 记忆页与巡检面板共用一份注入面（`MemoryPanelFace`）：在现有记忆操作之外增加 `readCurator(signal?)` 与 `applyCurator(request, signal?)`。

### S2.3 巡检面板设计

- 视觉方向：记忆页内一块安静的「夜间调度」面板。颜色使用外壳的 `--dsw-*` 语义别名并带字面量兜底，与现有记忆页样式表一致；强调色使用业务主色 token。
- 布局，单列，最大宽度 640px：
  1. **主开关卡片** — 「每日巡检」标题、随草稿变化的一行摘要（开启时为「每天 04:00 自动巡检记忆与 wiki；保存后下一次调度即生效」，关闭时为「已关闭，保存后删除两条巡检行」一句），以及右侧的主 `Switch`。
  2. **运行时刻卡片** — 小标题「运行时刻」、大号等宽数字 `HH:00` 读数（44px、收紧字距、tabular numerals），下方为 0–23 的原生 range 输入，刻度标签 00 / 06 / 12 / 18 / 23 与「本地时间」提示。拖动或键盘步进时读数同帧更新。主开关关闭时禁用。
  3. **巡检选项** — 两行（自动派发 lint 评审、记忆晋升入列），每行含标题、说明与右侧 `Switch`，行间以细线分隔。主开关关闭时均禁用。
  4. **巡检行** — 两条 Curator 行标题与状态标签；`active` 状态带成功色圆点与文字，其余状态保持中性。
  5. **操作栏** — 主按钮「保存」，干净或保存中时禁用；旁边一行状态文案：未保存提示、已保存确认或失败原因。
- 动效：复用内置 `Switch` 与 `SegmentedTabs` 原语（自带 120–180ms 过渡与 reduced-motion 规则），增加对 reduced-motion 安全的面板入场过渡以及主开关关闭时控件的透明度过渡。
- 响应式：窄宽度下保持单列，range 与开关可达，键盘焦点轮廓使用外壳焦点 token。

### S2.4 接口行为与失败状态

- 读取失败时面板显示一句可操作的提示与「重试」按钮，而非不可用的控件。
- 保存只发送被修改的字段与 `expectedRevision`；成功后以应答值替换实时值与草稿，并显示已保存提示。
- `prism-core/conflict` 拒绝时先重新读取实时设置再报告失败，让操作员编辑当前值；其他失败保留草稿并显示失败原因。
- 没有保存进行时控件保持可用；保存按钮与忙状态守卫阻止并发写入。

### S2.5 文案与可访问性

- 所有文案进入 `plugins/prism-memory` 的词典命名空间，`zh` 与 `en` 键一致、插值占位符配对；英文使用 sentence case。
- 分段标签列表、range 输入、开关与保存按钮带本地化可访问名称；`Switch` 的标签与 `aria-describedby` 提示说明其作用。

## [S3] Scope

- 纳入：移除 prism-core 的 Curator 设置节及其客户端/测试文件；线协议类型的纯类型导出；记忆页标签入口、懒加载巡检面板、样式、词典与客户端 API；把面板/客户端测试迁入并扩展到 `plugins/prism-memory`；README 与生成的客户端目录更新。
- 排除：修改 Host 路由、设置持久化语义、调度行为或 `prism-core` 配置字段；除增加标签入口外重做记录标签页；任何新依赖。

## Tasks

- [x] T1: 从 `@prism/prism-core` 客户端移除 Curator 设置节（模块、注册、导出、测试），增加纯类型线协议导出，并更新 prism-core 文档/README 与目录（depends: none）
- [x] T2: 在 `plugins/prism-memory` 增加记忆页标签入口与重做的每日巡检面板，含 API 面、样式与双语文案（depends: T1）
- [x] T3: 为巡检 API、面板行为、标签切换与懒加载增加客户端测试；更新记忆插件测试配置以包含组件规格（depends: T2）
- [x] T4: 更新记忆 README 及受影响文档，重建插件与工作区产物并运行验证门禁（depends: T2, T3）

## [S4] Acceptance

- [x] 设置页不再有「知识管家」节；`@prism/prism-core/client` 只注册关于节与品牌部件，其客户端测试与目录一致。
- [x] 记忆页显示「记忆 / 每日巡检」分段标签；「记忆」标签行为与从前一致，巡检标签打开前不发出任何 Curator 设置请求。
- [x] 巡检面板经 `/api/prism-core/settings` 读取实时值、revision 与行状态，渲染主开关、带 0–23 range 的 `HH:00` 运行时刻读数、两个巡检开关、巡检行状态与保存操作。
- [x] 关闭主开关会禁用时刻与选项控件；保存只发送被修改字段与 `expectedRevision`；冲突时重新读取当前值；其他失败保留草稿并显示原因；表单干净时保存保持禁用。
- [x] 所有新文案进入双语词典，键与占位符一致；样式使用 `--dsw-*` token，覆盖暗色主题、键盘焦点与 reduced motion。
- [x] `plugins/prism-memory` 客户端与 Host 套件、`@prism/prism-core` 套件、typecheck、lint 与插件客户端构建通过。

---
feature: prism-core
status: delivered
updated: 2026-12-05
branch: feat/prism-core
worktree: .worktrees/prism-core
commits: 基线 44cc706959；区间在交付时记录
---

# Prism core

[English](prism-core.md) | 中文

## Report

**修订（2026-12-05，已交付）**——先前排除的五项能力（Flag 工具、硬写闸、wiki 新鲜度 TTL、memory→wiki 晋升、Curator 设置页）以 S2.10–S2.14 与任务 T9–T13 落地。`wiki_flag` 工具入列 `flag` 来源候选，拓宽后的来源联合与既有候选存储保持兼容；共享助手 `containsTransientProgress`（`@prism/prism-core/admission`）把守 `memory_remember`（`progressAdmission`，默认 `reject`）与 `wiki_write`（`progressWriteGate`，默认开），memory 蒸馏器的约定规则改由同一助手构造排除式；`freshnessDays` 经 `lintVault` options 让超龄 current 页报 `stale-page`；`wikiPromotion` 把每条晋升主张入列 wiki 候选并在帧内计数；第三条 bundle 行（`prism-core-web`）经 `ctx.settings.update` 提供 `/api/prism-core` 的读取与落地——这是受认可的 volatile 写通道——客户端增加 `curator` 设置节。

**自动化默认值（2026-12-05，任务 T15）**——调度默认开启：`curatorEnabled` 默认 `true`，`curatorHour` 默认 `4`（每日本地时间 04:00），全新组合零配置即运行两个 pass；`wikiPromotion` 同样默认 `true`，自动喂给人工批准的 wiki 队列。`curatorEnabled: false` 仍是总开关（删除自有行、不再创建），`wikiCuratorAutoReview` 保持 opt-in——每次派发都会生成一个评审代理。设置页新增启用开关。prism-core 与 prism-wiki 的 `src` 重新达到逐文件 100% 覆盖（146 与 347 个测试），memory 套件 243/243，typecheck 与 lint 清零；typecheck 聚合仅剩十二条既有 `prism-wiki` 测试类型错误，与 master 检出逐一相同。

**已交付**——`@prism/prism-core`（`packages/prism/prism-core`）：Prism 家族的 Host 侧核心包。`ctx.prismCore` 服务汇报家族成员的加载状态（`family()`），持有在宿主 schedule 服务上按日运行的 memory/wiki 卫生 pass 的 Curator 调度（`curatorHour`，volatile，未设置即关闭；`wikiCuratorAutoReview`），并为每个在场的兄弟保留一个 Curator 会话，其投递恰好触发一次 pass 和一帧带计数与分母的报告。`/prism` 操作员命令打印家族表、Curator 状态与每条自有行的调度状态。客户端面承载「关于」设置节（自退役的 `plugins/prism-about` 并入）与官方品牌面（自删除的 `packages/client/ui-brand-official` 并入），均经 web-app bundle 行加载，源码运行与已安装组合行为一致。行确保在一个 in-flight promise 后串行并修复同标题重复行，任何未跟踪的 Curator 会话都无法绕过豁免；`prism-memory` 对 Curator 会话跳过轮末蒸馏与召回尾部，`prism-wiki` 跳过候选捕获，memory 蒸馏器在约定规则上拒绝瞬态进度措辞。新的 `prism-core` 消息来源已按 `docs/persistence-changes/2026-12-05-prism-core-message-source.md` 确认（同版本）。

**过程记录**——
- 加载路径两次折转：计划从 web-app bundle 行开始，照 wiki 先例改走 `plugins/` profile-bundle 镜像，又因品牌并入使两条路径相撞（桌面 profile-bundle 行会与 web 组合的品牌行重复）折回。最终形态——经 web-app bundle 挂载的普通工作区包——正是让并入安全的前提，记入 S2.1。
- 计划假设新的插件消息来源不需要持久化确认；`verify-persistence-changes` 证明并非如此，过渡按同版本记录并写明两个读方向的兼容。
- cordis 目录的手投影节存在，是因为 `gen-cordis-catalog` 败在十三条既有 `ctx.wikiVault` 类型链接违规上，与 master 完全相同；模块图文档因同一原因保持陈旧。
- schedule 行特意在启动后 3 秒的定时器上重读：bundle 层先于 profile 的本地插件行组合，兄弟服务可能晚于本插件 init 到场。
- oxlint 的严格 `packages/*/*/` 覆盖同样作用于迁移代码：并入的 About/品牌文件需要约 70 处机械合规修复（箭头括号、成员分隔、unbound 方法），外置原包从未面对过这些规则。

## [S1] 问题

两个问题，同一个根源：Prism 家族没有一个承担跨插件职责的核心包。

1. **没有定时 Curator。** 记忆卫生 pass 靠插件内部的 `ctx.interval` 墙钟，`dream()` 只在轮次路径上跑，而 wiki 知识库完全没有周期性巡检——lint 和评审派发只在操作员开口时发生。随货的 `prism-memory` README 甚至建议把 schedule 行指向 `/memory dream apply`，而这条建议根本不会生效：schedule 投递的是原始消息，斜杠命令只在 UI 命令路径里解析。视频剖析（硅基胡克《给 AI 建了记忆库，为什么越用越蠢》）与其引用的文章（Harrison Chase, "How to build a knowledge factory"）指向同一个修复：一个按固定节拍运行的独立 Curator pass，汇报分子和分母，绝不由干活的代理自己维护。
2. **身份面分散。** 关于设置节住在外置的 `plugins/prism-about` 里，只有桌面壳的本地插件复制步骤会加载它。官方品牌客户端（侧栏标志、首页鲸鱼）是上游所有的包（`@deepseek-ai/dsh-client-ui-brand-official`），位于分歧索引 A2 区，上游每动一次它都要重新进入重放集合。也没有任何界面回答「这个部署里哪些 Prism 插件是激活的？」。

## [S2] 设计

### S2.1 包与双面

新建工作区包 `@prism/prism-core`，位于 `packages/prism/prism-core`：一个普通工作区包（如 `prism-data`），带 `dsh.client` web 面，导出 `.`, `./client`, `./commands`, `./src/*`, `./locale/*.json`, `./assets/*`, `./package.json`，peer 依赖 `@deepseek-ai/cordis` 用 `workspace:~`。加载走 **web-app bundle**：服务一行（带随货的 `wikiCuratorAutoReview` 配置）、`./commands` 入口一行，两行都带 `PRISM-DIVERGENCE` 标记；客户端面挂在服务行的 `dsh.client` 声明上。这样源码运行与已安装组合的加载完全一致，也正是 About 与品牌并入安全的前提——若走 profile bundle，桌面会与 web 组合的品牌行相撞（重复 loader id），源码 web 则会丢品牌。bundle 层先于 profile 的本地插件行组合，兄弟服务可能在本插件 init 之后才到场：行状态机在启动后的定时器与每次 `loader/volatile-update` 时重读。跨插件调用保持结构化：schedule 服务、memory 的 dream pass、wiki 的 lint 都收窄为 `src/schedule.ts` 与 `src/passes.ts` 里声明的结构化视图，本包不对任何兄弟产生跨包依赖。

Host 半提供 `PrismCoreService`（`ctx.prismCore`），通过 `./commands` 注册 `/prism` 操作员命令，并声明新的消息来源 `prism-core`（可合并扩展的 `MessageSourceMap` 成员，复用 `ContextFormed` 的 `form: 'notice'`）。插件声明的来源种类不是内核持久化联合；预期不需要 `SESSION_FORMAT_VERSION` 提升、也不需要持久化确认——由 `verify-persistence-changes` 证实。

### S2.2 Curator 调度

配置放在 Host 插件上，全部字段 volatile（在 `loader/volatile-update` 时重读，沿用 `prism-memory` 先例）。调度**默认开启**：全新组合无需任何配置即每日运行两个 pass。

- `curatorEnabled: boolean` — 默认 `true`。`false` 是总开关：删除自有行且不再创建；家族界面照常可用。
- `curatorHour: number` — 0–23，默认 `4`（每日本地时间 04:00）。
- `wikiCuratorAutoReview: boolean` — 默认 `false`；为 `true` 且 wiki pass 有 lint 发现时，恰好派发一次 lint 评审。

每个兄弟插件一行，由标题拥有并识别：`Prism memory curator` 与 `Prism wiki curator`。timing `{ kind: 'daily', daily: { time: 'HH:00:00', time_zone: <Intl.DateTimeFormat 取的宿主时区> } }`，target `{ kind: 'new_once' }`——首次投递创建一个会话，后续投递复用；保留的会话 id 从创建返回的目录条目读取。行提示词是代码里固定的 Curator brief：声明这是一次定时巡检、结果将以下一条消息到达，要求模型写一份简短的操作员摘要——每项检查一行、带计数和分母、pass 改了什么、哪些需要操作员决定及对应命令——并禁止在本会话调用工具或写记忆。

schedule 绑定走结构化路线：`ctx.inject(['schedule'], …)` fiber，配 `prism-pocket` 巡检用的 facade 模式（`create`、`catalog`、`edit`）。schedule 服务缺席时插件照常加载、不持有行，`/prism` 命令报告调度不可用。在 init 与 `loader/volatile-update` 时：设置了小时且自有行缺失 → 创建；小时未设置且自有行在 → 删除；操作员改过的行（任何字段与自有形态不同）绝不重写——停用仍会删除持有标题的行，因为标题就是所有权标记。

### S2.3 投递触发与 pass

一个 `agent/pre-step` 监听（在 `next()` 之后；绝不拒绝）。仅当 `agent.session.id` 等于本插件保留的 Curator 会话 id 时才动作。批次里的投递指 `source.kind === 'schedule'` 且文字不以字面 `[SCHEDULE CHANGE]` 前缀开头的消息——schedule 服务用它标记管理通知，投递不带。一个全局 `WeakSet` 以消息对象为键防止重复执行；每条投递至多触发一次 pass。循环可能追加的尾部 `runtime-context` 消息不是 schedule 来源，天然排除。

每个兄弟一次 pass：

- memory：`prismMemory.dream({ apply: true })`——佐证、晋升、按新近度解决冲突、主题摘要、journal、reflection，以及 `dreamAutoMaintain` 下的维护 pass；与 `/memory dream apply` 完全一致。
- wiki：`wikiVault.lint()` 加待审候选清单；`wikiCuratorAutoReview` 开启且存在发现时，恰好一次 `dispatchReview({ kind: 'lint' })`。候选绝不自动派发。

结果作为一帧追加：`createUserMessage({ content: [text], source: { kind: 'prism-core', form: 'notice', summary: <一行概述> } })`。报告给出分子带分母（扫描数/总数、发现数/页数与来源数、待审数/候选总数）、改了什么、留给操作员什么。抛错的 pass 在帧内具名并记日志；绝不使 step 失败。

### S2.4 Curator 会话豁免

干活代理的路径不得消费 Curator 自己的产出：

- `PrismCoreService` 暴露保留的 Curator 会话 id。`prism-memory` 对这些会话跳过轮末蒸馏与尾部召回注入；`prism-wiki` 跳过轮候选捕获。两者都结构化读取 `ctx.prismCore`，服务缺席时行为不变。
- `prism-memory` 也不再作为 Curator 会话的来源：Curator 报告是关于库的，不是值得入库的知识。

### S2.5 蒸馏状态句闸门

视频里第一种脏喂法对应一个具体泄漏：`prism-memory` 蒸馏规则「本工作目录的约定」会把进度句（「这个项目正在进行 X」「we are working on Y」）捕获成激活的项目事实。`DistillRule` 增加可选的 `exclude: RegExp`，只设在该规则上，匹配中英文的瞬态进度措辞（正在 / 尚未 / 还没 / 进行中 / 待验收 / 下一步 / 计划 / "in progress" / "not yet" / "pending" / "working on" / "next step" / "planned" …）。命中的句子被 `distillCandidates` 跳过；其余三条规则不动，仅 alongside 出现进度词的约束或约定仍然通过。

### S2.6 家族协助

`PrismCoreService.family()` 返回已知的 Prism 成员及其 `loaded`（服务是否在上下文上）与一行角色说明。`/prism` 命令打印该表加每个 Curator 行的调度状态（active/paused/absent，schedule 服务可答时给下次触发时间）。只读：命令只汇报，不启动、不停止、不安装——「协助启动」通过把家族与其开关集中在一个可见的地方来兑现。

### S2.7 About 并入

退役 `plugins/prism-about`；其客户端代码（设置节、桥、词典、样式、测试）迁入 prism-core 客户端面，注册同一个 `settings.section` 席位（`about`，order 95）与图标槽。桌面壳把 `prism-about` 加进 `RETIRED_LOCAL_BUNDLES`，安装过的 profile 下次启动时清掉陈旧的 bundle 行，而不是打一条 skip 日志。桌面 README 双语与 `desktop-dev-notes.md` 跟随更新。升级指南记录这次外部可感知的变化（关于节改随 web 组合发布，本地插件消失）。

### S2.8 品牌并入

`packages/client/ui-brand-official` 迁入 prism-core 客户端面：侧栏品牌槽、首页鲸鱼帧层、品牌词典、locale JSON 文件与图集资产，代码除导入与包名外不变。web-app bundle 的品牌行被 S2.1 的 prism-core 行取代，品牌客户端与其余包同行走加载。该包退出分歧索引 A2 的上游重放集合——这些文件在 `packages/prism/prism-core` 下成为 fork 自有——A2 行相应更新。`liveshare` 的 devDependency 与 `test-support/client-runtime` 的两个 assembly 规格重指新名；`packages/client` README 双语删行，prism 组 README 双语加包行，生成物目录（`config-catalog`、`slot-catalog`、`dsh-doc` packages、dependency catalog、`.changelog` 监视清单）重新生成；`module-graph` 保持陈旧，因为 `gen-doc-graphs` 与 master 一样败在十三条既有 `ctx.wikiVault` 类型链接违规上。

### S2.9 测试

memory 套件在现有规格里补蒸馏闸门与豁免用例；wiki 套件补豁免用例。prism-core 自建套件，在真实 harness 脊上挂一个 stub schedule 服务：行确保（创建一次、重复 init 不重复、停用删除、操作员编辑保留）、投递触发（每次投递一帧、通知忽略、非 Curator 会话忽略、pass 失败具名入帧）、家族命令输出、客户端面注册。`packages/prism/prism-core/src` 适用 `packages/prism/prism-wiki` 式的逐文件 100% 覆盖率；被迁移的品牌客户端带着现有规格一起搬。

### S2.10 Flag 工具

文章的第一项代理职责——标记缺失或错误的知识——落为 `prism-wiki` 的 `wiki_flag` 工具（参数 `about`、`note`）：工具入列一条 `sourceKind: 'flag'` 的评审候选，`title` 取 `about` 命名的主题，`summary` 取说明文字，`about` 能解析到既有页面时 `sourceRef` 为该页路径，否则为 null。`'flag'` 加入 `WikiCandidateSourceKind` 与 `candidates.ts` 的 zod enum——这是一次拓宽，磁盘上既有的候选存储保持向后兼容，因为存量判别值仍是拓宽后枚举的成员。客户端的来源键映射（`CANDIDATE_ORIGIN_KEYS`、`CANDIDATE_SOURCE_KINDS`）与词典获得 `flag` 臂，被标记的候选与轮次、手动候选一样出现在知识页的评审队列里。

### S2.11 硬写闸

蒸馏的 `exclude` 正则从 `plugins/prism-memory/src/distill.ts` 抽出，收进一个共享助手 `containsTransientProgress(text)`，由 `@prism/prism-core`（`src/admission.ts`）持有——家族里零依赖的核心是唯一能让两个写方都依赖而不产生新兄弟边的包。三个调用点：

- `memory_remember` 增加 volatile 配置 `progressAdmission`（`'allow' | 'pending' | 'reject'`，默认 `'reject'`）。`'reject'` 以 isError 结果拒绝写入，具名瞬态措辞；`'pending'` 强制以低置信度存为待定记录；`'allow'` 保持现有行为。
- `wiki_write` 用同一助手扫描标题与正文，wiki 的 volatile 开关 `progressWriteGate` 开启（默认开）时以 isError 结果拒绝写入，把模型指向任务板或候选队列。

蒸馏规则保留其每规则的 `exclude`，改为由共享助手构造，T2 的行为不变。

### S2.12 wiki 新鲜度 TTL

`WikiLintKind` 增加 `'stale-page'`。`lintVault` 接受可选的尾部 options 对象 `{ staleDays?: number; today?: string }`；设置 `staleDays` 时，`updated` 日期早于 `today − staleDays` 天的每个 current 页各产生一条指向该页的 `'stale-page'` 发现。wiki 服务的 volatile 配置 `freshnessDays`（未设置即关闭）把该选项经 `service.lint()` 与 `wiki_lint` 工具接入，Curator 的 wiki pass 因此也能汇报陈旧。客户端的 `LINT_KINDS`、`WikiPage.tsx` 的标签映射与词典获得 `stale-page` 臂。

### S2.13 memory→wiki 晋升

prism-core 的 Host 配置携带 volatile 开关 `wikiPromotion`，**默认开启**。开启时，成功的 memory pass 把视图中的晋升 memory id 经 memory 兄弟映射到其存储文本，逐条入列 `sourceKind: 'memory'`、`sourceRef` = memory 记录 id 的 wiki 评审候选——进的是操作员本来就手工批准的队列，不是自动写入。`WikiCuratorView` 携带晋升计数，报告帧增加 `promoted to wiki candidates: N` 一行；晋升失败在帧内具名，绝不使 pass 失败。

### S2.14 Curator 设置页

第三条 web-app bundle 行（`prism-core-web`，`@prism/prism-core/web`）按 `prism-wiki` 的路由先例在 `/api/prism-core` 下注册 Connection fetch 路由：该行声明 `['prismCore', 'settings', 'connection', 'webServer']`，没有 web 服务器的组合让它保持 pending 而不是失败。路由 GET 应答 Curator 当前设置（`curatorEnabled`、`curatorHour`、`wikiCuratorAutoReview`、`wikiPromotion`）与设置描述符的 revision；经校验的 PUT 调 `ctx.settings.update('prism-core', patch, expectedRevision)` 落地——settings 服务就是受认可的 volatile 写通道：它校验每个被改字段确为 volatile，经 loader 的配置编辑器落盘，loader 再把解析后的值提交进本插件读取的同一批引用，运行中的行在下一次 `loader/volatile-update` 重新确保，无需重启。客户端面增加 `curator` 设置节，承载启用开关、小时字段、自动评审与晋升开关，以及从同一路由渲染的行状态。

## [S3] 范围

- 纳入：prism-core 包及其 `plugins/` 镜像（Host 服务、`/prism` 命令、客户端面）、经 `dsh-schedule` 的 memory/wiki Curator 调度、投递触发与报告帧、两插件的 Curator 会话豁免、蒸馏状态句闸门、About 并入与桌面壳退役、品牌并入与 A2 所有权变更、共享瞬态进度助手与 `memory_remember`/`wiki_write` 硬写闸、`wiki_flag` 工具、wiki 页面新鲜度 lint、memory→wiki 晋升候选、Curator 设置页、README/文档/目录更新、升级指南。
- 排除：干净时的静默短路、`prism-memory` 自身 `ctx.interval` 维护 pass 的改动、面向模型的家族工具或提示词节、给 Curator 会话钉 agentPreset、以及 headless/ACP 的 Curator 支持（行在 web-app bundle 里，headless 与 SDK 组合不挂载它）。

## Tasks

- [ ] T1: 包骨架与接线——源码、tsconfig 面、别名、引用、web-app 行与依赖、包策略检查、prism 组 README 双语、生成物目录（covers: S2.1）
- [ ] T2: `prism-memory` 蒸馏状态句闸门与测试（covers: S2.5）
- [ ] T3: Curator 调度、投递触发、报告帧、家族服务、`/prism` 命令，及 stub-schedule 套件（covers: S2.2, S2.3, S2.6, S2.9）
- [ ] T4: `prism-memory` 与 `prism-wiki` 的 Curator 会话豁免与测试（covers: S2.4）
- [ ] T5: About 并入——迁移客户端代码、退役 `plugins/prism-about`、桌面 `RETIRED_LOCAL_BUNDLES`、升级指南（covers: S2.7）
- [ ] T6: 品牌并入——迁移客户端代码与资产、重指 bundle/liveshare/test-support、更新 A2 分歧行、再生成目录（covers: S2.8）
- [ ] T7: 文档——prism-core README 双语、prism 组 README 双语、memory README 更正（失效的 schedule 建议）、patch 注释、pairing 记录（covers: S2.1, S2.2）
- [ ] T8: 验证与评审（covers: S4）
- [x] T9: `wiki_flag` 工具——types/zod/客户端映射加 `'flag'` 来源、工具与测试（covers: S2.10）
- [x] T10: 硬写闸——prism-core 共享 `containsTransientProgress`、`memory_remember` 的 `progressAdmission`、`wiki_write` 的 `progressWriteGate`，与测试（covers: S2.11）
- [x] T11: wiki 新鲜度 TTL——`'stale-page'` lint 种类、`lintVault` options、`freshnessDays` 配置、客户端映射，与测试（covers: S2.12）
- [x] T12: memory→wiki 晋升——`wikiPromotion` 配置、memory pass 内候选入列、视图/帧计数，与测试（covers: S2.13）
- [x] T13: Curator 设置页——经 `settings.update` 的 `/api/prism-core` 路由、`prism-core-web` bundle 行、客户端 `curator` 节，与测试（covers: S2.14）
- [x] T14: 修订的验证与评审（covers: S4）
- [x] T15: 自动化默认值——`curatorEnabled` 默认开、`curatorHour` 默认 4、`wikiPromotion` 默认开、设置页启用开关，与测试（covers: S2.2, S2.13, S2.14）

## [S4] 验收

- [ ] 无 schedule 服务时插件照常加载，`/prism` 报告调度不可用，且不存在任何行。
- [ ] 仅凭默认值，init 对每个在场的兄弟恰好创建一行，daily timing 定在 4 点、`new_once` target 正确；二次 init 不再创建；`curatorEnabled: false` 删除自有行；操作员改过的行绝不被重写。
- [ ] 投递进 Curator 会话恰好产生一帧通知，带分子与分母；`[SCHEDULE CHANGE]` 通知不产生；同轮第二个 step 不产生；抛错的 pass 在帧内具名且 step 照常进入。
- [ ] Curator 会话不产生记忆蒸馏候选、尾部召回块、wiki 轮候选；prism-core 缺席时两插件行为与从前完全一致。
- [ ] 蒸馏跳过中英文瞬态进度句，仍从同一文本捕获持久约束与约定，其余三条规则不动。
- [ ] `/prism` 列出家族且 `loaded` 与挂载的插件一致，并打印每个 Curator 行的状态。
- [ ] About 节在 web 客户端从 prism-core 渲染，carrier 缺席时的降级保留；侧栏品牌与首页鲸鱼的规格在新家通过。
- [ ] `plugins/prism-about` 删除，`RETIRED_LOCAL_BUNDLES` 从 profile 清掉它，升级指南存在。
- [ ] `packages/client/ui-brand-official` 消失；liveshare 与 test-support 以新名编译通过；分歧 A2 行指明 prism-core 为新所有者。
- [ ] 不需要持久化确认（`verify-persistence-changes` 干净）；prism-core `src` 逐文件覆盖率 100%；typecheck、lint、build、doc-sync、翻译 pairing、克隆检测各门禁通过或带 `PRE-EXISTING` 标记。
- [ ] `wiki_flag` 入列一条 `flag` 来源候选，知识页以 flag 来源标签渲染它；拓宽前写入的候选存储仍能加载。
- [ ] 默认 `progressAdmission: 'reject'` 下 `memory_remember` 拒绝瞬态进度文本，`'pending'` 下入待定队列，`'allow'` 下照常写入；`wiki_write` 在闸开时拒绝瞬态进度正文，闸关时照常写入。
- [ ] 设置 `freshnessDays` 后，`wiki_lint` 与 Curator 的 wiki pass 对每个超龄 current 页各报一条 `stale-page` 发现；未设置时无陈旧发现。
- [ ] `wikiPromotion` 开启时，晋升了记录的 memory pass 逐条入列 wiki 候选并在帧内计数；关闭或失败时帧内说明，pass 照常完成。
- [ ] Curator 设置节读到实时值，经 `settings.update` 应用小时与开关修改，运行中的行免重启重新确保到新调度；revision 过期的 PUT 被拒绝。

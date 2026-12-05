---
feature: prism-core
status: in-progress
updated: 2026-12-05
branch: feat/prism-core
worktree: .worktrees/prism-core
commits: 基线 44cc706959；区间在交付时记录
---

# Prism core

[English](prism-core.md) | 中文

## Report

进行中。Curator 调度、家族状态面、About 并入与品牌并入已在下文定案；实现尚未开始。

## [S1] 问题

两个问题，同一个根源：Prism 家族没有一个承担跨插件职责的核心包。

1. **没有定时 Curator。** 记忆卫生 pass 靠插件内部的 `ctx.interval` 墙钟，`dream()` 只在轮次路径上跑，而 wiki 知识库完全没有周期性巡检——lint 和评审派发只在操作员开口时发生。随货的 `prism-memory` README 甚至建议把 schedule 行指向 `/memory dream apply`，而这条建议根本不会生效：schedule 投递的是原始消息，斜杠命令只在 UI 命令路径里解析。视频剖析（硅基胡克《给 AI 建了记忆库，为什么越用越蠢》）与其引用的文章（Harrison Chase, "How to build a knowledge factory"）指向同一个修复：一个按固定节拍运行的独立 Curator pass，汇报分子和分母，绝不由干活的代理自己维护。
2. **身份面分散。** 关于设置节住在外置的 `plugins/prism-about` 里，只有桌面壳的本地插件复制步骤会加载它。官方品牌客户端（侧栏标志、首页鲸鱼）是上游所有的包（`@deepseek-ai/dsh-client-ui-brand-official`），位于分歧索引 A2 区，上游每动一次它都要重新进入重放集合。也没有任何界面回答「这个部署里哪些 Prism 插件是激活的？」。

## [S2] 设计

### S2.1 包与双面

新建工作区包 `@prism/prism-core`，位于 `packages/prism/prism-core`：一个普通工作区包（如 `prism-data`），带 `dsh.client` web 面，导出 `.`, `./client`, `./commands`, `./src/*`, `./locale/*.json`, `./assets/*`, `./package.json`，peer 依赖 `@deepseek-ai/cordis` 用 `workspace:~`。加载走 **web-app bundle**：服务一行（带随货的 `wikiCuratorAutoReview` 配置）、`./commands` 入口一行，两行都带 `PRISM-DIVERGENCE` 标记；客户端面挂在服务行的 `dsh.client` 声明上。这样源码运行与已安装组合的加载完全一致，也正是 About 与品牌并入安全的前提——若走 profile bundle，桌面会与 web 组合的品牌行相撞（重复 loader id），源码 web 则会丢品牌。bundle 层先于 profile 的本地插件行组合，兄弟服务可能在本插件 init 之后才到场：行状态机在启动后的定时器与每次 `loader/volatile-update` 时重读。跨插件调用保持结构化：schedule 服务、memory 的 dream pass、wiki 的 lint 都收窄为 `src/schedule.ts` 与 `src/passes.ts` 里声明的结构化视图，本包不对任何兄弟产生跨包依赖。

Host 半提供 `PrismCoreService`（`ctx.prismCore`），通过 `./commands` 注册 `/prism` 操作员命令，并声明新的消息来源 `prism-core`（可合并扩展的 `MessageSourceMap` 成员，复用 `ContextFormed` 的 `form: 'notice'`）。插件声明的来源种类不是内核持久化联合；预期不需要 `SESSION_FORMAT_VERSION` 提升、也不需要持久化确认——由 `verify-persistence-changes` 证实。

### S2.2 Curator 调度

配置放在 Host 插件上，全部字段 volatile（在 `loader/volatile-update` 时重读，沿用 `prism-memory` 先例）：

- `curatorHour?: number` — 0–23。未设置时整体停用调度（默认）。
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

## [S3] 范围

- 纳入：prism-core 包及其 `plugins/` 镜像（Host 服务、`/prism` 命令、客户端面）、经 `dsh-schedule` 的 memory/wiki Curator 调度、投递触发与报告帧、两插件的 Curator 会话豁免、蒸馏状态句闸门、About 并入与桌面壳退役、品牌并入与 A2 所有权变更、README/文档/目录更新、升级指南。
- 排除：文章里的 Flag 工具、`memory_remember`/`wiki_write` 的硬写闸、wiki 页面新鲜度/TTL、memory→wiki 晋升、Curator 的设置页开关、干净时的静默短路、`prism-memory` 自身 `ctx.interval` 维护 pass 的改动、面向模型的家族工具或提示词节、给 Curator 会话钉 agentPreset、以及 headless/ACP 的 Curator 支持（行在 web-app bundle 里，headless 与 SDK 组合不挂载它）。

## Tasks

- [ ] T1: 包骨架与接线——源码、tsconfig 面、别名、引用、web-app 行与依赖、包策略检查、prism 组 README 双语、生成物目录（covers: S2.1）
- [ ] T2: `prism-memory` 蒸馏状态句闸门与测试（covers: S2.5）
- [ ] T3: Curator 调度、投递触发、报告帧、家族服务、`/prism` 命令，及 stub-schedule 套件（covers: S2.2, S2.3, S2.6, S2.9）
- [ ] T4: `prism-memory` 与 `prism-wiki` 的 Curator 会话豁免与测试（covers: S2.4）
- [ ] T5: About 并入——迁移客户端代码、退役 `plugins/prism-about`、桌面 `RETIRED_LOCAL_BUNDLES`、升级指南（covers: S2.7）
- [ ] T6: 品牌并入——迁移客户端代码与资产、重指 bundle/liveshare/test-support、更新 A2 分歧行、再生成目录（covers: S2.8）
- [ ] T7: 文档——prism-core README 双语、prism 组 README 双语、memory README 更正（失效的 schedule 建议）、patch 注释、pairing 记录（covers: S2.1, S2.2）
- [ ] T8: 验证与评审（covers: S4）

## [S4] 验收

- [ ] 无 schedule 服务时插件照常加载，`/prism` 报告调度不可用，且不存在任何行。
- [ ] 设置 `curatorHour` 后，init 对每个在场的兄弟恰好创建一行，daily timing 与 `new_once` target 正确；二次 init 不再创建；取消小时删除自有行；操作员改过的行绝不被重写。
- [ ] 投递进 Curator 会话恰好产生一帧通知，带分子与分母；`[SCHEDULE CHANGE]` 通知不产生；同轮第二个 step 不产生；抛错的 pass 在帧内具名且 step 照常进入。
- [ ] Curator 会话不产生记忆蒸馏候选、尾部召回块、wiki 轮候选；prism-core 缺席时两插件行为与从前完全一致。
- [ ] 蒸馏跳过中英文瞬态进度句，仍从同一文本捕获持久约束与约定，其余三条规则不动。
- [ ] `/prism` 列出家族且 `loaded` 与挂载的插件一致，并打印每个 Curator 行的状态。
- [ ] About 节在 web 客户端从 prism-core 渲染，carrier 缺席时的降级保留；侧栏品牌与首页鲸鱼的规格在新家通过。
- [ ] `plugins/prism-about` 删除，`RETIRED_LOCAL_BUNDLES` 从 profile 清掉它，升级指南存在。
- [ ] `packages/client/ui-brand-official` 消失；liveshare 与 test-support 以新名编译通过；分歧 A2 行指明 prism-core 为新所有者。
- [ ] 不需要持久化确认（`verify-persistence-changes` 干净）；prism-core `src` 逐文件覆盖率 100%；typecheck、lint、build、doc-sync、翻译 pairing、克隆检测各门禁通过或带 `PRE-EXISTING` 标记。

---
feature: context-recovery-map
status: delivered
updated: 2026-12-15
branch: feat/context-recovery-map
commits: 0baab89c68..9e9d545872
---

# 上下文恢复账本与增量代码地图

[English](context-recovery-map.md) | 中文

## Report

**What was built** — 三件事，全部落在插件层，`packages/**` 一行未改。

1. 分层提示词（`plugins/prism-guardrails`）：`compose` 段落改为「短内核 + 仅激活阶段的详细规则」，激活阶段由恢复账本命名；`ponytail` 的收尾注记改为仅在存在未验证项或已知风险时要求。实测段落 1,243 字节，未分层渲染为 2,480 字节——每次装配省约 1,237 字节（约 50%）；`lite`/`full` 的阶段契约与停止条件、反漂移规则保持不变。
2. 恢复账本（新入口 `prism-guardrails/ledger`）：`workflow_update` 工具整体替换一份快照，落盘为带插件自有 source kind 的 `user/message` 并以 `surfaceOp: replace` 自替换上一节点——表面始终只有一份当前账本，典型 314 字节、上限饱和 12,844 字节；host-only 投影 `prismRecoveryLedger` 折叠该消息，投影折叠完整提交日志，因此压缩影子化后状态存活、段落每次组装重渲染激活阶段；第二个 agent 挂到同一会话即可读到同一快照，无需前一个 agent 的过程。Implement 阶段规则要求委派时收回固定交接包并记入账本 `agents` 字段；内核恢复指针指向项目代码地图。
3. 项目代码地图（新插件 `plugins/prism-code-map`）：`.dsh/context/code-map.md` 根索引 + `.dsh/context/maps/` 分区，分区写入记录所覆盖每个文件的 sha256；`code_map_update` 整体替换写入（路径限制在工作区内、缺失文件拒绝、根索引有写入上限），`code_map_verify` 重哈希并只报告变更/缺失的文件；prompt 段落指示「先读索引、过期只重勘受影响文件」。地图从不注入 prompt，模型按需用 read 读取。

**Verification** — `vitest plugins/prism-guardrails` 239/239（含 4 个真实 headless profile e2e，证明账本行在真实装配中加载）；`vitest plugins/prism-code-map` 12/12；两插件 `tsc -p tsconfig.json --noEmit` 通过；oxlint（staged 配置）对 7 个触及文件 0 warning 0 error；`gen-tool-catalog` 重跑无差异（plugins/ 工具不入目录，与 prism-memory 一致）；README 双语配对校验一致；`pnpm run duplication` 41 处克隆与 master 基线完全一致且不含新文件；`doc-typecheck` 失败清单与 master 基线逐条一致。仓库级 doc 门禁（doc-typecheck、docs build、doc graphs、verify-md-links、verify-cordis-catalog、translation pairing 全库、verify-client-catalog、verify-package-paths、verify-export-jsdoc、doc-site tests）仍失败——全部在 master 基线上同样失败（PRE-EXISTING：提交 76acd5d9be 退役 ui-brand-official 后未重新生成 docs/module-graph.md、prism-wiki 的 14 条 typert type-link 违规、prism-browser 缺 README.i18n.yaml 等，master 上部分被未跟踪残留目录掩盖）。

**Journey log** —

- 插件不能新增 SessionEventMap 事件类型：持久化目录生成器只扫 `packages/*/*/src`，experimental 的 plugin record 只允许 `packages/experimental` 调用（`verify-plugin-record-callers` 门禁）。账本改为「带插件 source kind 的自替换 user/message + host-only 投影」——模型可见必可从日志重建天然成立，旧读取器零风险。
- 压缩摘要增强是 compaction backend 的专属责任（唯一代码缝在其 `summarize` 子类），插件无法从外部改写。账本恢复改走投影路径：投影折叠完整提交日志、不受表面影子化影响，段落每次组装重渲染——backend 一行未动，恢复语义反而更强。
- 真实 profile 的 e2e（capability.e2e.spec.ts）在新 worktree 需要全仓 `build:artifacts` 产物才能运行，先跑会全挂——环境前置，不是代码缺陷；构建后 4/4 通过。
- 按类别计量的上下文分配器与跨消息引用级去重记为后续工作：固定容量上限 + 既有 pruner/microcompact 覆盖了实质（修正案 S2.6/S2.7 已记录）。
- `prism-*` 插件（plugins/ 树）的工具不进 `docs/tool-catalog.md`——生成器只收录 packages/ 树的工具，与 prism-memory 无目录条目一致。

## [S1] Problem

`compose-next`、`ponytail` 和 DSH 的会话压缩各自保存一部分状态。提示词把完整流程、审批门、代理交接和防漂移规则一次性放进上下文，长任务因此产生持续的输入成本。压缩后模型通常只看到摘要，当前阶段、已完成任务、关键文件和下一步如果没有被摘要准确保留，就会重新勘测仓库、重复询问或重复派 agent。

每个项目还缺少一份 agent 可复用的代码地图。一个 agent 已经完成的入口定位、模块关系、测试位置和未知点没有被结构化保存，新对话或新 agent 只能从零开始搜索。

目标是让 DSH 在保持可恢复性的前提下减少常驻提示词和重复勘测成本。恢复信息进入小型持久化账本，仓库勘测结果进入项目级增量代码地图，压缩摘要只引用两者。

## [S2] Design

### S2.1 分层提示词

将 `compose-next` 的常驻内容收敛为一段短内核，内容只包含当前阶段选择、任务账本更新、验证要求、停止条件和恢复入口。详细阶段规则按当前阶段加载，完成阶段后不再重复注入。`lite` 只保留 Orient、Spec、Implement、Verify、Review 所需规则，`full` 才加载 Grill、Workspace、Finalize、Finish 的规则。

`ponytail` 只负责最小实现、复用现有能力和避免无请求的扩展。影响面盘点、恢复账本和代码地图由 Compose 的共享流程负责，删除两份提示词中重复的要求。每次响应结尾只在确有未验证项或已知风险时记录一行。

### S2.2 持久化恢复账本

账本载体复用现有事件面，不新增 SessionEventMap 事件类型：持久化目录只扫描 packages 源，插件声明的事件类型不会进入已知事件集，experimental 的 plugin record 也只允许 packages/experimental 调用。每次更新以插件自有 source kind 追加一条 `user/message`，并用 `surfaceOp: replace` 自替换上一个账本节点，表面始终只保留一份当前快照；一个 host-only 的 session projection（`prismRecoveryLedger`）折叠该 source 的消息。账本字段保持小而稳定，包含 feature、当前阶段、当前任务、已完成任务、下一步、用户约束、最近验证结果、活跃 agent 状态和代码地图引用。字段只保存可影响下一步决策的事实，不保存完整对话、工具原文或推理过程。

账本的更新必须写入 session log：快照就是一条普通持久化 user message，模型可见必可从日志重建天然成立。恢复或压缩后，compose 段落从投影重渲染当前阶段规则，模型需要细节时再通过表面上的账本快照、文件读取或地图查询路径取得。

账本不替代原始 session log。未知写入结果、失效 projection 或版本不兼容时，系统保留原始事件并标记需要重新确认的字段，不用过期账本继续推进。

### S2.3 项目级增量代码地图

在项目工作区维护 `.dsh/context/code-map.md` 作为当前索引，并按需维护 `.dsh/context/maps/` 下的分区地图。地图使用稳定的项目相对路径、符号名和经过验证的行号，记录入口、关键模块、调用方向、配置入口、测试位置、生成文件边界、已知限制和未解决问题。每条事实带文件哈希或提交基线，便于判断是否过期。

agent 完成一次有价值的仓库勘测、一个 Compose 任务或一次代码修改后，更新受影响分区和根索引。没有新证据时不重写地图。新对话或新 agent 的第一步读取根索引，再只读取与当前任务和未过期地图条目相关的文件。地图只作为导航索引，代码和测试仍是事实来源。

地图生成采用确定性扫描优先。入口、导出、配置、测试和依赖关系由已有索引或静态分析提取，agent 只补充模块职责、关键约束和未知点。地图达到预算后保留摘要与引用，详细分区按需读取，避免把整个项目地图放进模型上下文。

### S2.4 压缩与恢复策略

压缩前优先裁剪大型工具结果和已由地图覆盖的重复勘测文本。压缩摘要本身不嵌入账本：摘要增强是 compaction backend 的专属责任（唯一代码缝在其 summarize 子类），本轮不改 backend，记为后续工作。账本恢复走投影路径——投影折叠完整提交日志，不受表面影子化影响，compose 段落每次组装都从投影重渲染当前阶段规则，压缩后依然成立。摘要不得复制代码地图全文或完整 skill 文本。

恢复顺序固定为读取 workflow recovery projection、读取代码地图根索引、读取当前任务的分区地图、最后读取源文件和测试。若地图的提交基线或文件哈希失效，先标记对应条目过期，再对当前任务涉及的最小文件集合重新勘测。

### S2.5 兼容性与边界

新投影与消息 source kind 遵循 DSH 的持久化与合并扩展规则；不新增 SessionEventMap 成员，因此无需持久化目录变更或 SDK 期望输出更新。旧 session 没有账本时投影状态为空，compose 段落渲染内核加首个阶段规则，并在下一次任务边界由工具补齐。地图文件属于项目工作区数据，默认不包含密钥、完整工具输出、用户隐私或大段源码。

本方案先解决会话恢复和仓库勘测复用，不改变模型供应商、不引入新的模型调用、不把完整历史永久放进 prompt，也不把地图当作自动执行授权。

### S2.6 上下文预算分配

预算由固定容量上限与既有裁剪机制承担，不新建按类别计量的分配器子系统（记为后续工作）：账本字段有硬上限，超限由工具在边界拒绝；代码地图根索引有写入上限；工具结果由 `compaction-tool-result-pruner` 的阈值和 `prism-microcompact` 的步进清理淘汰。淘汰语义保留当前任务、约束、阻塞、失败证据和下一步。验证通过对比优化前后的实际输入长度取证。

### S2.7 工具结果投影与引用去重

工具结果投影复用既有机制：`compaction-tool-result-pruner` 保留头部与尾部、完整输出留在日志（可按引用恢复），`prism-microcompact` 在步进时主动清理过期工具结果。段落与表面不重复注入同一内容：账本快照只在表面出现一次，compose 段落只携带阶段规则与指针。跨消息的引用级去重记为后续工作。

### S2.8 Agent 交接包

交接包以 compose 规则中的固定约定落地：委派时要求子 agent 返回小型 handoff packet（任务标识、状态、修改文件、验证命令与结果、未决项、下一步、地图更新），主 agent 通过账本工具把它写入 agents 字段；完整过程通过子会话引用取得。失败交接必须保留失败命令、首个错误位置和已排除路径。基于委派 outputSchema 的结构化强制记为后续候选。

### S2.9 稳定前缀与动态后缀

将 DSH 固定规则、项目约束、Compose 短内核和工具协议放在稳定前缀。当前任务、账本、工作集、最近验证和地图引用放在动态后缀。上下文组装保持前缀内容和顺序稳定，减少重复重组并为 provider prompt cache 留出可复用的前缀。

## [S3] Scope

- In scope：Compose 与 Ponytail 的分层提示词；workflow recovery projection 及其 session 事件；压缩替换与恢复注入；项目级根代码地图和分区地图；增量失效判断；上下文预算分配；工具结果投影与引用去重；标准化 agent 交接包；稳定前缀与动态后缀；新对话与新 agent 的读取顺序；单元、持久化、压缩恢复和真实 agent 流程测试；README 与持久化变更说明。
- Out of scope：重写 DSH compaction 算法；改变 provider 或模型路由；自动修改业务代码；把完整历史、工具原文或源码全文写入地图；地图驱动的自动执行和权限授予；Web 地图可视化。

## Tasks

- [x] T1：核验 DSH session event、projection、compaction、skill loading 和现有 Prism memory/task 能力，确定最小归属包与事件兼容策略 (depends: none) covers: S2.2, S2.5
- [x] T2：将 Compose 与 Ponytail 提示词改为分层短内核，消除共享规则重复，并保留显式 full 模式的完整约束 (depends: T1) covers: S2.1
- [x] T3：实现恢复账本服务（自替换 user message 快照 + host-only 投影 + `workflow_update` 工具）与旧 session 空账本路径 (depends: T1) covers: S2.2, S2.5
- [x] T4：实现项目级根代码地图、分区地图、文件哈希失效判断和增量更新入口 (depends: T1) covers: S2.3
- [x] T5：把地图和恢复账本接入压缩、恢复、新对话和新 agent 的最小读取路径 (depends: T3, T4) covers: S2.4
- [x] T6：把账本与地图接入固定容量上限和既有工具结果裁剪（pruner 与 microcompact 配置），并保持稳定前缀与动态后缀的段落顺序 (depends: T1, T2) covers: S2.6, S2.7, S2.9
- [x] T7：在 compose 规则中落地标准交接包约定，并把失败证据和地图更新接入账本 agents 字段 (depends: T3, T4) covers: S2.8
- [x] T8：补充提示词预算、工具结果投影、交接恢复、projection 重建、压缩后恢复、地图增量更新和跨 agent 复用测试，并更新文档 (depends: T5, T6, T7) covers: S2.1, S2.4, S2.6, S2.7, S2.8, S2.9

## [S4] Acceptance

- [x] A1：默认 Compose 请求只携带短内核；未激活阶段的详细规则不进入模型上下文；`lite` 和 `full` 的阶段行为与现有契约一致。
- [x] A2：Ponytail 与 Compose 不重复注入恢复、代码地图和同义防漂移规则，最小实现要求仍覆盖复用、根因、验证和安全边界。
- [x] A3：会话写入的恢复账本可由 session log 和 projection 重建，压缩后保留当前阶段、未完成任务、下一步、阻塞、验证结果、活跃 agent 和地图引用。
- [x] A4：旧 session 没有恢复账本时能够继续运行，并在下一次任务边界生成可重建的账本。
- [x] A5：一个项目完成一次勘测或任务后生成根代码地图和受影响分区地图，新 agent 读取索引后能定位当前任务的入口、实现文件、测试文件和未决点，不重复读取无关分区。
- [x] A6：文件提交基线或哈希变化会使对应地图条目标记过期，只重新勘测受影响分区；未变化分区继续复用。
- [x] A7：压缩摘要不包含完整地图、完整 skill 文本、大型工具原文或源码全文，恢复路径按账本、根索引、分区地图、源文件顺序工作。
- [x] A8：projection 重建、压缩后重启恢复、地图失效、跨 agent 读取和现有 Compose、Ponytail 回归测试通过，且记录实际 token 预算或输入长度变化。
- [x] A9：账本与地图写入有固定容量上限，超限由工具在边界拒绝；工具结果由既有 pruner 阈值淘汰，淘汰语义保留当前任务、约束、阻塞、失败证据和下一步。
- [x] A10：大型工具结果以 pruner 的头尾紧凑投影进入上下文，完整输出留在日志并可按引用恢复；账本快照只在表面出现一次，compose 段落不重复注入账本内容。
- [x] A11：新 agent 能从账本 agents 字段的固定交接包恢复任务状态、失败证据、地图更新和下一步，不需要读取前 agent 的完整过程。
- [x] A12：固定规则和工具协议构成稳定前缀，任务账本、工作集、验证结果和地图引用构成动态后缀；验证记录能比较优化前后的实际输入长度。

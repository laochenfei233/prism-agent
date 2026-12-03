---
feature: prism-wiki-routing
status: delivered
updated: 2026-12-03
branch: feat/prism-wiki-routing
worktree: .worktrees/prism-wiki-routing
commits: 9c633368be..ae1d486437
---

# Prism Wiki 知识路由、Agent 运行时自动注入与评审入库闭环

[English](prism-wiki-routing.md) | 中文

## Report

**已构建内容** — 对 `@prism/prism-wiki` 完成全栈增强，覆盖 Vault 核心、Agent 运行时接入、`/wiki` 运维命令、宿主 Fetch API 与 Web 知识库页面，让沉淀下来的 wiki 页面在后续 Agent 运行时真正被自动运用，并在用户显式批准下通过独立评审 Agent 编译回流。`VaultFiles` 新增 `<vaultRoot>/routes.yml` 声明式路由表、`AGENTS.md` 乐观修订读写、页面删除以及页面重命名/移动（自动保留旧别名并改写所有引用页的 `[[wikilinks]]` 与 `contradicts`）。确定性零 LLM 调用的四信号知识路由器（`src/router.ts`）融合 `routes.yml` 规则、结构化元数据与短词（<3 字符）词边界匹配、FTS5 BM25 命中及一跳 `[[wikilinks]]` 邻居，按严格字符预算输出渐进披露的 `<prism-wiki-context>`；`WikiVaultService.search()` 同步复用短词回退。

在 `agent/pre-step` 中，`WikiVaultService` 仅在真实用户消息（`source.kind === 'user'`）进入步骤时于尾部追加单条缓存安全消息，合并每会话一次的 `<prism-wiki-schema>` 与路由命中的 `<prism-wiki-context>`，由已提交的 `prismWiki` `sessionProjections` 折叠去重（在 `compaction/summary` 后重置，无投影服务时回退到进程内记录）。在 `agent/turn-stopping` 中，未直接写库的实质性回合以零 LLM 调用的方式登记为 `<vaultRoot>/.wiki/candidates.json` 中的 `pending` 候选；经用户显式批准（`/wiki review` 或 `POST /api/prism-wiki/review-dispatch`）后，原子占坑候选并经 `ctx.agents.create` 启动独立评审编译 Agent（失败自动回滚）。新增 13 条 `/api/prism-wiki/*` 路由支撑五标签 Web 知识库页面（`页面`、`路由`工作台含可折叠注入预览与规则编辑器、`来源与评审`、`搜索`、`健康与规范`），并将最新 `0.2.3-alpha.2` 构建产物同步镜像至 `plugins/prism-wiki`。

**验证** —
- `npx vitest run packages/prism/prism-wiki --coverage --coverage.include="packages/prism/prism-wiki/src/**"`: PASS（11 个测试文件、328 条测试，全部 13 个可执行 `src/` 文件 100/100/100/100 覆盖率）。
- `pnpm run typecheck`: PASS（全仓 5 个编译面退出码 0）；`npx tsc -b packages/prism/prism-wiki/tsconfig.host.json packages/prism/prism-wiki/tsconfig.client.json`: PASS（0 错误）。
- `cd packages/prism/prism-wiki && npx tsdown --env.DSH_BUILD_FACE host && npx tsdown --env.DSH_BUILD_FACE client && node scripts/smoke.mjs`: PASS（`prism-wiki smoke: ok`，host 149.53 kB、client 108.91 kB）。
- `npx oxlint packages/prism/prism-wiki/src`: PASS（18 个文件 0 警告 0 错误）。
- `npx tsx scripts/verify-client-ui-i18n.ts`: PASS（`prism-wiki` 零违规）；`verify-export-jsdoc`、`verify-package-dependencies`、`verify-doc-budgets`、`verify-translation-pairing`（3 组配对一致）全过。
- 针对 `9c633368be..ae1d486437` 的独立评审与复审：**Approve（通过）**（初审发现的 7 项严重问题全部修复并复验通过）。

**历程记录** —
1. ASCII 短词若直接子串匹配会让 `in` 误中 `routing`，改为 ASCII 词边界匹配 + 中文子串匹配后误命中消除且一跳链接扩展恢复准确。
2. 独立评审抓出 `latestHumanPromptText` 会选中 `agent-loop` 尾部追加的 `runtime-context` 且空步也会触发工作区注入，改为严格过滤 `source.kind === 'user'` 后一并根除。
3. `formatRouteFrame` 用精确包装开销替代固定 80 字符估算，保证 `previewText.length <= maxChars` 严格成立且零命中预算下不输出空 `<prism-wiki-context paths="">` 包装。
4. `dispatchReview` 改为先串行 `markDispatched` 占坑再 `ctx.agents.create`、失败时 `revertDispatch` 回滚，堵住并发双击的 TOCTOU 重复拉起竞态。
5. `tsdown` 0.22 会把 `factory: (require) =>` 压缩成 `factory:require=>`，同步放宽 `scripts/smoke.mjs` 正则以兼容压缩产物。

## [S1] Problem

`@prism/prism-wiki` 目前已在 `<DSH home>/knowledge` 落地了 Karpathy 风格的 LLM wiki，具备五个模型工具、`/wiki` 命令、六条宿主 Fetch 路由和三标签 Web 页面，但在普通 Agent 运行过程中依然处于被动状态。静态系统提示词只有六句协议说明，`AGENTS.md` 要等模型自己先调用 `wiki_*` 工具后才会下发，插件从未在回合开始前主动把相关知识路由并注入给模型。结果是日常对话很少用上已经沉淀好的知识库，除非人手工提醒。

检索与知识库运维也存在四处明确缺口。第一，SQLite FTS5 `trigram` 对少于 3 个字符的短词（如 `Go`、`DB`、两字中文词）返回零命中，也无法按工作区、关键词或标签显式绑定入口页面。第二，Web 知识库页面只有六条基础读写搜检路由，无法列出或上传 `raw/` 来源、调试知识路由、在线编辑 `AGENTS.md`、删除或重命名页面并同步更新 `[[wikilinks]]`，也无法从页面派发 Agent 编译知识。第三，缺少用户授权门槛下的“待审候选 → 独立评审 Agent 评估 → 通过再编译入库”闭环。第四，预构建桌面镜像 `plugins/prism-wiki` 滞后于源码 `packages/prism/prism-wiki`（`0.1.0` 对比 `0.2.3-alpha.2`）。

## [S2] Design

### S2.1 Vault 核心扩展：`routes.yml`、页面删改重命名与 Schema 编辑

`packages/prism/prism-wiki/src/vault.ts` 中的 `VaultFiles` 新增四类带修订校验的原子操作，同时保持 `raw/` 只读以及 `index.md` / `log.md` 由插件派生拥有：

- **声明式路由表（`<vaultRoot>/routes.yml`）**：可选的 YAML 文件，由人、模型和 Web 共同维护，使用零新增运行时依赖的确定性解析与序列化。每条规则声明 `id`、`description`、`enabled`（布尔）、`workspace`（不区分大小写的 posix 路径子串或 `*` 通配符数组）、`keywords`（不区分大小写的关键词子串数组）、`tags`（小写标签数组）、`pages`（vault 相对页面路径或目录前缀如 `concepts/`）、`mode`（`'full' | 'summary'`）与 `priority`（整数，默认 `0`）。文件缺失时返回空规则列表且修订号为 `null`；格式损坏时显式读写报 `WIKI_ROUTES_INVALID`，但绝不让 Agent 回合崩溃。`writeRoutes(rules, expectedRevision?)` 校验每条规则、拒绝过期修订号（`WIKI_REVISION_CONFLICT`）、原子落盘并追加 `routes` 日志行。
- **页面删除（`deletePage(path, expectedRevision?)`）**：校验页面存在，传入 `expectedRevision` 时核对修订号（不匹配返回携带当前页的 `WIKI_REVISION_CONFLICT`），删除 `wiki/<path>`，重新生成 `index.md`，并追加 `delete` 日志行。
- **页面重命名/移动（`renamePage(fromPath, toPath, expectedRevision?)`）**：校验源页面存在与修订号，校验目标路径合法且尚未存在（拒绝静默覆盖并报 `WIKI_REVISION_CONFLICT`），按目标目录对齐 `frontmatter.type`，若旧 slug 不在 `aliases` 中则自动补入，原子写入新路径并移除旧文件，同时扫描 `wiki/` 下所有引用页原子改写其中的 `[[wikilinks]]` 与 `contradicts` 引用（保留 `|display` 与 `#heading` 后缀），刷新 `index.md` 并追加 `rename` 日志行，返回 `{ page, updatedReferrers }`。
- **Schema 编辑（`readSchemaWithRevision()`、`writeSchema(text, expectedRevision?)`）**：计算 `<vaultRoot>/AGENTS.md` 的 SHA-256 修订号，拒绝过期保存（`WIKI_REVISION_CONFLICT`），受 `maxPageChars` 上限约束原子写入，并追加 `schema` 日志行。

### S2.2 确定性多信号知识路由器（`src/router.ts`）

纯函数、零额外 LLM 调用的路由器基于 `(entries, rules, request, ftsHits)` 计算排序命中并输出可解释命中轨迹（`WikiRouteResult`）：

1. **信号 1 — 声明式规则（`routes.yml`）**：对每条已启用且全部非空条件命中的规则（`workspace` 匹配归一化后的 `request.workspace`；`keywords` 至少一项命中 `request.query`；`tags` 命中查询词或匹配带有该标签的目标页），解析 `rule.pages`（精确页面或目录前缀），赋予权重 `100 + rule.priority`，应用规则声明的 `mode`（`'full' | 'summary'`）并记录 `{ kind: 'rule', ruleId, detail }`。
2. **信号 2 — 结构化元数据匹配**：从 `request.query` 提取归一化词元（长度 >= 2 的 ASCII 词、长度 >= 2 的中文连续串及其二字切片）与 `request.workspace` 目录名；对精确命中 `title`/`aliases` 加 `60`，命中 `tags`/路径 slug 加 `35`，短词（<3 字符）正文命中加 `20`，补齐 SQLite FTS5 `trigram` 的短词盲区。
3. **信号 3 — FTS5 BM25 命中**：合入 `WikiSearchIndex` 预计算的排序结果（按名次加 `40` 递减至 `15`），保留命中片段并记录 `{ kind: 'fts', detail }`。
4. **信号 4 — 一跳 `[[wikilinks]]` 图扩展**：对靠前的主命中页面（规则/元数据/FTS），沿已解析出链与反向链接扩展一跳（加 `12`，固定为 `mode: 'summary'`，记录 `{ kind: 'link', from }`）。

状态策略：`status === 'superseded'` 的页面默认排除，除非被命中的 `routes.yml` 规则显式点名；`status === 'disputed'` 或 `contradicts` 非空的页面在路由结果中标出 `disputed: true` 与冲突列表。位于 `excludePaths`（本会话已注入过）的页面会被跳过以避免重复注入。

**渐进披露装配（`formatRouteFrame`）**：严格遵守 `maxPages`（受 `autoRouteMaxPages` 钳制）与 `maxChars`（受 `autoRouteMaxChars` 钳制）。升级为 `mode: 'full'` 的页面（命中 `full` 规则，或得分 >= 60 的首位主命中）带入 frontmatter 元数据与正文（超预算截断）；其余命中与一跳关联页以紧凑索引卡片呈现（`path`、`title`、`type`、`status`、`tags`、命中原因与 160 字导语/节选）。整体包在 `<prism-wiki-context paths="...">...</prism-wiki-context>` 内，方便会话投影确定性提取已注入路径。

`WikiVaultService.search()` 同样在查询包含少于 3 个字符的词元时启用元数据/正文回退，使 `wiki_search` 与 Web 搜索同步受益。

### S2.3 Agent 运行时自动注入与会话级持久去重（`src/service.ts`）

`WikiVaultService` 保持 `ctx.systemPrompt.section`（顺序 `2550`）中的 `DEFAULT_PROTOCOL` 字节稳定，不破坏请求前缀的 KV-Cache。新增经校验的 `Volatile` 配置项：

- `autoRouteEnabled: boolean`（默认 `true`）
- `autoRouteMaxPages: number`（整数 >= 1，默认 `5`）
- `autoRouteMaxChars: number`（整数 >= 500，默认 `6000`）
- `captureCandidatesOnTurnEnd: boolean`（默认 `true`）
- `candidateMinChars: number`（整数 >= 50，默认 `400`）
- `maxPendingCandidates: number`（整数 >= 1，默认 `50`）
- `maxCandidateChars: number`（整数 >= 200，默认 `8000`）

**会话级持久去重**：通过 `ctx.inject(['sessionProjections'], ...)` 可选绑定 `ctx.sessionProjections`（注册键 `'prismWiki'`、`stateVersion: 1`，折叠 `source.kind === 'prism-wiki'` 的 `user/message` 记录 `{ injectedPages: string[], schemaDelivered: boolean }`，并在遇到压缩摘要事件后重置以允许压缩后重新召回）。未挂载 `sessionProjections` 时（如最小单元测试夹具）回退到进程内 `WeakMap<Agent, SessionWikiState>`。

**`agent/pre-step` 尾部注入**：先调用 `await next()`；若未拒绝且未中止，从 `decision.messages` 提取最新用户消息文本，读取 `workspace = agent.session.header.cwd`。当 `autoRouteEnabled` 开启且磁盘上已有至少一个 wiki 页面时运行 `route()` 并排除已注入页面（未配置 `vaultRoot` 或库尚未初始化时直接跳过，不在无关会话中建空目录）。当存在路由命中（或工具调用触发了 `schemaPending`）时，在尾部追加至多一条 `source: { kind: 'prism-wiki', form: 'snapshot', sections }` 的 `user/message`，合并每会话一次的 `<prism-wiki-schema>` 与本次 `<prism-wiki-context>`。自动路由里的知识库级错误（`WikiError`、`WikiVaultError`）只做收容不让步骤失败，其他意外错误仍向上抛出。

### S2.4 用户授权的待审候选队列与独立评审编译 Agent（`src/candidates.ts`、`src/service.ts`）

**候选存储（`<vaultRoot>/.wiki/candidates.json`）**：位于插件私有目录 `.wiki/` 内的原子临时文件 + rename JSON 存储，在用户批准前绝不触碰 `wiki/` 或 `raw/`。每条 `WikiReviewCandidate` 记录 `id`、`title`、`sourceKind`（`'turn' | 'raw-source' | 'manual'`）、`sourceRef`（会话 ID 或 `raw/` 路径）、`workspace`、`summary`（受 `maxCandidateChars` 约束）、`createdAt`、`status`（`'pending' | 'dispatched' | 'rejected'`）、`reviewSessionId` 与 `note`。待审条目超出 `maxPendingCandidates` 时淘汰最旧的 `pending` 条目。

**回合结束候选登记（`agent/turn-stopping`）**：零 LLM 调用、零 `wiki/` 或 `raw/` 写入。当 `captureCandidatesOnTurnEnd` 开启时，检查刚结束回合的用户消息与助手终稿；跳过本身就是 wiki 评审会话的对话、总字符数低于 `candidateMinChars` 的短对话，以及本回合已经调用过 `wiki_write` 的对话。确定性地在 `.wiki/candidates.json` 记入一条 `pending` 候选等待人工审批。登记过程中的知识库级错误只做收容，绝不影响回合收尾。

**用户显式允许 → 独立评审编译 Agent（`dispatchReview`）**：仅由人的显式操作触发（Web 按钮 `POST /api/prism-wiki/review-dispatch` 或 `/wiki review` 命令）。通过 `ctx.inject(...)` 可选绑定 `ctx.agents` 与 `ctx.agentDefaultModel`；若当前 profile 没有 `ctx.agents`，返回明确错误 `PRISM_WIKI_AGENTS_UNAVAILABLE`。可用时生成新 `SessionId` 并登记进评审会话集合（防自我捕获），调用 `ctx.agents.create({ sessionId, agentOptions, meta: { cwd } })`，再通过 `agent.followup(createUserMessage(...))` 投入结构化的**先评审后编译**提示：

- 针对 `'candidate'` 或 `'source'`：要求评审 Agent 先读 `AGENTS.md`，用 `wiki_search` 与 `wiki_read` 检查关联页面，评审该材料是否具备长期价值、是否与现有页面重复或冲突；**不值得入库时直接说明驳回理由且不做任何 `wiki_write`**；通过评审时再归档原文到 `raw/`（若是候选条目），调用 `wiki_write` 编译或更新受影响页面（维护 `[[wikilinks]]`、`sources`、`contradicts`），并调用 `wiki_source integrate` 确认集成。
- 针对 `'lint'`：要求 Agent 运行 `wiki_lint`，逐项核查并按 `AGENTS.md` 修复可安全处理的健康问题。
- 针对 `'query'`：要求 Agent 围绕指定或路由命中的页面综合回答，必要时沉淀综述页。

派发候选后会将其状态更新为 `'dispatched'` 并记录 `reviewSessionId`，返回 `{ sessionId, candidateId }`。操作员也可直接驳回/忽略待审候选（`dismissCandidate(id, note?)`），不启动任何 Agent。

### S2.5 模型工具与 `/wiki` 操作员命令

- **工具（`src/tools.ts`）**：维持五个工具上限（`wiki_search`、`wiki_read`、`wiki_write`、`wiki_source`、`wiki_lint`），避免扩张缓存前缀的工具 schema。`wiki_search` 通过 `WikiVaultService.search()` 自动获得短词（<3 字符）召回能力；`wiki_write` 登记调用方 `Agent` 以便本回合结束时不重复生成待审候选。
- **命令（`src/commands.ts`）**：在不增加工具 schema 成本的前提下为 `/wiki` 扩展五个子命令：
  - `route <query>` — 用当前会话 `cwd` 试跑知识路由器并输出排序命中、注入模式与信号原因。
  - `candidates` — 列出等待用户批准的待审候选。
  - `review <id-or-raw-path>` — 用户显式批准并对指定候选 ID 或 `raw/` 路径派发独立评审编译 Agent。
  - `delete <page>` — 删除指定 wiki 页面。
  - `rename <from> <to>` — 重命名/移动页面并汇报同步改写的引用页。

### S2.6 宿主 Fetch 路由（`/api/prism-wiki/*`）

保留现有六条 `POST` 路由（`list`、`read`、`search`、`save`、`source`、`lint`）并保持向后兼容，在 `ctx.connection.fetch` 的 `/api/prism-wiki` 前缀下新增十三条精确 `POST` 路由（全部经 `zod` 校验并返回 `WikiResponse<T>`）：

- `/route` — `{ query, workspace?, maxPages?, maxChars? }` -> `{ hits, previewText, truncated }`
- `/routes-get` — `{}` -> `{ rules, revision }`
- `/routes-save` — `{ rules, expectedRevision? }` -> `{ rules, revision }`
- `/sources` — `{}` -> `{ sources }`
- `/source-add` — `{ path, text }` -> `{ source }`
- `/candidates` — `{}` -> `{ candidates }`
- `/candidate-add` — `{ title, summary, workspace? }` -> `{ candidate }`
- `/candidate-dismiss` — `{ id, note? }` -> `{ candidate }`
- `/review-dispatch` — 判别联合 `{ kind: 'candidate', candidateId } | { kind: 'source', path } | { kind: 'lint' } | { kind: 'query', query, pages? }` -> `{ sessionId, candidateId? }`
- `/delete` — `{ path, expectedRevision? }` -> `{ deleted: true, path }`
- `/rename` — `{ fromPath, toPath, expectedRevision? }` -> `{ page, updatedReferrers }`
- `/schema-get` — `{}` -> `{ text, revision }`
- `/schema-save` — `{ text, expectedRevision? }` -> `{ text, revision }`

### S2.7 Web 知识库页面升级（`src/client/*`）

全部产品文案归口到 `src/client/locales.ts`（`en` 与 `zh`），零硬编码文本。视觉遵循宿主 `--dsw-alias-*` 设计令牌与共享原语（`Button`、`Input`、`SegmentedTabs`、`DisclosureRow`、`Pill`、`Tag`、`StateDot`、`PathLabel`、`MarkdownText`、`Toast`），以 **知识路由工作台（Knowledge Routing Workbench）** 作为标志性交互面：

- **五个主标签页**：`Page`（页面）| `Routes`（路由）| `Sources & Review`（来源与评审）| `Search`（检索）| `Health & Schema`（健康与规范）。
- **页面页**：保留原有目录树、阅读器、wikilink、反向链接、原位来源阅读与冲突并排编辑；新增**重命名/移动**控件（输入新路径并提示已更新引用页数）、两步确认**删除**，以及针对当前页的**向 Agent 提问/评审**入口。
- **路由页**：上方为**实时路由测试台**（输入查询词与可选工作区路径，展示排序命中卡片、彩色信号标签 `rule`/`title`/`alias`/`tag`/`fts`/`link`、`full`/`summary` 注入模式标记、`disputed` 冲突提示，以及可折叠的 `<prism-wiki-context>` 实际注入预览）；下方为**声明式规则编辑器（`routes.yml`）**（支持开关、增删改规则与乐观修订号保存）。
- **来源与评审页**：上方为**待审候选队列**（展示回合捕获与手工提交的候选摘要、工作区/来源标识、显式的**「允许并派发 Agent 评审入库」**按钮、**「忽略」**按钮及**「提交笔记待审」**表单）；下方为 **`raw/` 原始来源列表**（显示已集成/待集成状态点、原位阅读、**「新增来源」**粘贴或文本文件上传表单，以及未集成来源的一键评审派发）。
- **健康与规范页**：保留巡检报告并增加一键**「派发 Agent 修复巡检问题」**，新增内联 **`AGENTS.md` 规范编辑器**（带 `expectedRevision` 冲突检测）。

### S2.8 打包、镜像同步、覆盖率与文档

- 更新 `packages/prism/prism-wiki/cordis.patch.yml` 补充新配置默认值。
- 维持 `packages/prism/prism-wiki/src/` 全部受管源文件 100% 逐文件语句/分支/函数/行覆盖率（`vitest.config.ts` 中仍仅豁免 `src/client/index.tsx`）。
- 构建 host 与 client 双面产物（`tsc -b`、`tsdown`），执行 `node scripts/smoke.mjs`，并将最新构建产物（`lib/`、`cordis.patch.yml`、`package.json`、`LICENSE`、`README.{md,zh.md}`、`README.i18n.yaml`）镜像到 `plugins/prism-wiki`，同步拉齐桌面端版本至 `0.2.3-alpha.2`。
- 更新双语文档（`packages/prism/prism-wiki/README.{md,zh.md}`、`plugins/prism-wiki/README.{md,zh.md}` 与本规格双语对）并重新记录翻译配对。

## [S3] Scope

- **范围内**：`packages/prism/prism-wiki`（`types.ts`、`vault.ts`、`router.ts`、`candidates.ts`、`search.ts`、`service.ts`、`tools.ts`、`commands.ts`、`web-contract.ts`、`web.ts`、`client/api.ts`、`client/locales.ts`、`client/WikiPage.tsx`、`client/WikiPage.module.css`、`client/index.tsx`、`cordis.patch.yml`、`README.{md,zh.md}` 与全套测试）、预构建镜像 `plugins/prism-wiki`，以及本双语规格文档。
- **范围外**：不做向量 embedding 或外部重排器；不在自动路由或回合结束候选登记中引入隐藏 LLM 调用；不改动桌面端 Rust/Tauri 壳代码（`setup.rs` 已自动扫描加载 `plugins/*`）；不修改 `@prism/prism-memory`；不做图谱画布可视化；不在既有 jsdom + 真实宿主 Loader 组合测试之外另建 Playwright 浏览器夹具。

## Tasks

- [x] T1: 共享类型与 Vault 核心扩展（`routes.yml` 解析/序列化、`deletePage`、`renamePage` 含 wikilink 改写、`readSchemaWithRevision`/`writeSchema`）与单元测试 (covers: S2.1; depends: none)
- [x] T2: 确定性多信号知识路由器（`src/router.ts`）与 `WikiVaultService.search()` 短词回退 + 单元测试 (covers: S2.2; depends: T1)
- [x] T3: 评审候选存储（`src/candidates.ts`）与 `WikiVaultService` 运行时接线（`sessionProjections` 去重、`agent/pre-step` 渐进披露自动注入、`agent/turn-stopping` 零 LLM 候选捕获、`dispatchReview` 评审 Agent 启动）+ `cordis.patch.yml` 默认值 + 单元测试 (covers: S2.3, S2.4; depends: T1, T2)
- [x] T4: 工具回合写入追踪（`src/tools.ts`）与 `/wiki` 新子命令（`route`、`candidates`、`review`、`delete`、`rename`）+ 单元测试 (covers: S2.5; depends: T3)
- [x] T5: 宿主 Fetch 路由（`src/web-contract.ts`、`src/web.ts`）覆盖路由测试、路由表读写、来源列表与新增、候选管理、评审派发、页面删改重命名与 `AGENTS.md` 编辑 + 路由与真实 Loader 组合测试 (covers: S2.6; depends: T3)
- [x] T6: Web 知识库页面升级（`src/client/api.ts`、`locales.ts`、`WikiPage.tsx`、`WikiPage.module.css`、`index.tsx`）：路由工作台、来源与待审队列、页面删改重命名与问答派发、规范编辑器 + 客户端组件测试 (covers: S2.7; depends: T5)
- [x] T7: `packages/prism/prism-wiki/src` 100% 逐文件覆盖率清零、双面构建与烟测、镜像同步到 `plugins/prism-wiki`、更新双语 README 与配对记录 (covers: S2.8; depends: T4, T6)

## [S4] Acceptance

- [x] `routes.yml` 规则支持解析、校验、序列化与乐观 `expectedRevision` 保存；损坏的 `routes.yml` 在显式读写时报错，但绝不导致 Agent 回合崩溃。
- [x] 知识路由器融合声明式规则、元数据精确/词元匹配（含少于 3 字符的短词）、FTS5 命中与一跳 `[[wikilinks]]`，默认排除 `superseded` 页面（除非规则显式点名），标注 `disputed`/`contradicts` 页面，并在 `autoRouteMaxChars` 预算内输出渐进披露上下文。
- [x] `agent/pre-step` 在路由命中时于尾部追加单条缓存安全的 `<prism-wiki-context>` 消息，经 `sessionProjections`（及无投影时的进程内回退）跨步骤/恢复去重，并保持 `DEFAULT_PROTOCOL` 字节跨请求不变。
- [x] `agent/turn-stopping` 将符合条件的实质性回合登记为 `pending` 候选，零 LLM 调用且不改写 `wiki/`/`raw/`，跳过本回合已写库或本身为评审会话的对话，并执行 `maxPendingCandidates` 上限。
- [x] 用户批准触发的 `dispatchReview` 拉起独立评审编译 Agent 会话，将候选标记为 `dispatched` 并记录 `reviewSessionId`；缺失 `ctx.agents` 时返回 `PRISM_WIKI_AGENTS_UNAVAILABLE`。
- [x] `deletePage`、`renamePage`（同步改写所有引用页的 `[[wikilinks]]` 与 `contradicts`）和 `writeSchema` 均校验乐观修订号，并保持 `index.md` 与 `log.md` 一致。
- [x] `/wiki` 支持 `route`、`candidates`、`review`、`delete`、`rename` 子命令，且保持五个模型工具上限不变。
- [x] 全部新增 `/api/prism-wiki/*` 宿主 Fetch 路由校验请求体、返回 `WikiResponse` 信封，并通过真实 Loader 组合测试。
- [x] Web 知识库页面提供页面（含重命名/删除/提问）、路由（实时测试台 + 规则编辑）、来源与评审（待审批准/忽略 + `raw/` 列表/新增/评审）、检索、健康与规范（巡检修复派发 + `AGENTS.md` 编辑），且零硬编码文案（`verify-client-ui-i18n` 通过）。
- [x] `packages/prism/prism-wiki` 通过 `vitest` 且达到 100% 逐文件覆盖率，host/client 双面 `tsc -b`、`oxlint`、`node scripts/smoke.mjs` 与双语配对门禁全过，`plugins/prism-wiki` 已同步最新构建产物。

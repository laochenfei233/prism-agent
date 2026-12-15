---
feature: upstream-resync-0.3.0-rc.2
status: delivered
updated: 2026-12-15
branch: resync/upstream-0.3.0-rc.2
worktree: .worktrees/upstream-resync-0.3.0-rc.2
base: 8977ef740848c7270fd812d4642e414981c6214a
upstream_base: bb6cdc38265d7e445b9ae6e18ff025cc918a9b87
upstream: 3c8592f5417a5cb74e52832ac656260f3a3b58ee
upstream_tree: 9b84a48b023148cdd088045346d0829b2f43b9cd
commits: 8977ef740848c7270fd812d4642e414981c6214a..387a4ee272
---

# Prism Agent 升级至 dsh-v0.3.0-rc.2

[English](upstream-resync-0.3.0-rc.2.md) | 中文

## 报告

**已构建内容** —— rc.2 内容增量（`bb6cdc3826..3c8592f5417a5cb74e52832ac656260f3a3b58ee`）已应用到 Prism `8977ef7408` 之上，保持 Prism 历史独立，按子系统解决 172 个演练冲突路径，并保留 Tauri 桌面、运行时固定版本、更新渠道、Pocket 访问规则与冻结归档笔记 blob。T3 已提交为 `9583dc10e6`，目录与文档修复延续到 `4cc7875400`，交付记录随恢复的规格一并提交。

**验证** —— 类型检查 5/5、构建 10/10、build:check 2/2 与 22 项快速文档门禁通过。针对性的单元、插件、浏览器、Pocket、配置、构建态导入与桌面检查按下方记录通过；Windows Tauri NSIS 安装包与桥接冒烟通过。macOS 与原生签名辅助程序覆盖仍是明确的平台缺口。参考材料记录在 S2.4 与 S2.5。

**历程记录** —— `git read-tree` 物化移除了已提交的规格文件；已从 `5e10ef50a9` 恢复并写入本交付记录。Windows esbuild 临时文件删除阻塞 `docs:build` 与 `tool-catalog` 检查（rc.1 已记录同类阻塞）；`verify-persistence-changes` 因既有的 Prism fork 历史失败，已在 `8977ef7408` 上复现。3 个 `prism-meeting` 客户端页面失败已在 `8977ef7408` 上复现。

## [S1] 问题

在协调后的 Prism rc.1 基线上应用固定的上游 rc.2 修复，同时保留独立 Prism 历史、Tauri 桌面发行方式、已部署的 Pocket 访问规则，以及 master 上现有的搜索、菜单和上下文恢复行为。

## [S2] 设计

### S2.1 冲突勘测

Git 2.55.0.windows.3 执行 `git merge-tree --write-tree --name-only --merge-base=bb6cdc3826 8977ef7408 3c8592f541`。它退出码为 1，得到 172 个不同冲突路径，与 Prism 侧为 `96fbc78eb5` 的演练一致。提交的目标解析为树 `9b84a48b023148cdd088045346d0829b2f43b9cd`；关闭重命名检测后的单独比较另发现冲突清单外的 178 个重叠路径。

### S2.2 集成顺序

使用前置元数据中的固定版本将 rc.2 作为内容应用：在 Prism 分支展开演练结果，按子系统保留或适配每项上游改动，保持 Tauri 为桌面外壳、保持 Prism CLI 包标识与依赖、保留归档笔记 blob、退役上游已退役的生成文档/目录，并重新生成仍由生成器维护的产物。任一侧变更时重录双语配对记录。

### S2.3 行为与验证

保留 Tauri 打包、运行时固定版本与更新渠道、Pocket 路由准入、搜索/菜单/会话面板行为、CUA 设置与 `cua-mcp`、旧版 `agents` 加载、Guardrails 上下文恢复、Prism Core 命令与 Prism Team 的构建态导入、Browser 客户端类型、无 LLM 的 Memory，以及导入 Session 标题读取。归因于基线既有行为的失败必须先在 `8977ef7408` 上复现。

### S2.4 处置记录

冲突路径按共享同一处置决定的最小子系统集合分组。以下覆盖全部 172 个冲突路径。

| 子系统 | 路径数 | 处置 |
|---|---:|---|
| `.github/workflows` | 9 | 保留 fork 对 Tauri 工作流之外工作流的删除；上游 CI/签名工作流继续不引入。 |
| `apps/cli` | 2 | `composition.md` 已退役并删除；`package.json` 保留 `prism-agent` 名称、描述、bin 与恢复的依赖，版本为 `0.3.0-rc.2`，采纳上游删除 `dsh-cua-bundle`。 |
| `apps/desktop` | 26 | 22 个 Electron 文件恢复保持删除；README 对与 sidecar 保留 Tauri README；`package.json` 保留 Tauri 脚本与标识，版本为 `0.3.0-rc.2`。 |
| `apps/desktop-host`、`apps/desktop-publisher`、`apps/web` | 3 | `package.json` 与 `desktop-channel.e2e.ts` 恢复随 Electron 树保持删除。 |
| `docs/` | 12 | 6 个内容冲突：`development` 对与生成的 capability-seams/persistence sidecar/schema 通过合并和 `gen-persistence-catalog` 协调；6 个上游删除产物（`dependency-catalog.json`、`event-producer-consumer.*`、`module-graph` 对）删除。 |
| `.agents/notes` | 67 | 24 个归档桌面笔记恢复保持删除；18 个恢复路径（5 组 implemented 三元组 + proposed 桌面更新三元组）保持删除；18 个旧 sidecar 在上游归档迁移后删除；2 组笔记三元组内容合并为指向归档目标的链接并重录 sidecar；manifest 重新封存新增 1152 个产物，同时保持全部 2,787 个既有封存笔记产物不变。 |
| `packages/` | 29 | README/sidecar 对合并（`packages`、`client`、`client/connection`、`experimental`、`frame-forwarding`）；`web-app/package.json` 依赖并集；`prism-data/package.json` 保留 Prism 清单并升到 `0.3.0-rc.2`（上游 `ui-brand-official` 重命名检测副产物保持退役）；8 个 frame-forwarding 桌面/Kit e2e 恢复保持删除；移动包与 sidecar 冲突就地解决。 |
| `scripts/` | 19 | 12 个内容冲突协调（Prism CUA helper 按新包路径保留并采纳 Windows helper 校验，生成器/文档门禁合并，采纳上游 dependency-catalog 退役，更新 baseline/budget/project-doc-site 期望）；2 个 dependency-catalog 记录删除；5 个工作流/CUA 构建输入恢复保持删除。 |
| 根文件 | 5 | `.gitignore` 合并 CUA 路径与 Prism 条目；`AGENTS.md` 采用上游精简并保留 Prism Tauri 措辞；`pnpm-lock.yaml` 采用 rc.2 锁文件并由 `pnpm install` 协调；`tsconfig.base.json` 合并 Prism 别名与移动包路径；`tsconfig.host.json` 采用上游 glob、保留 `jsx`、恢复 Prism 专用引用并移除缺失的 Electron 引用与排除 `prism-team` 测试。 |
| **合计** | **172** | **每个冲突路径均有处置。** |

全部 57 个待恢复路径（Prism 已删除而上游修改的路径）保持删除：9 个上游工作流、25 个 Electron 桌面/host/publisher/channel 文件、5 个工作流/CUA 打包脚本与 18 个笔记（5 组 implemented 三元组 + 1 组 proposed 三元组）。8 个 frame-forwarding 桌面/Kit e2e 重命名恢复与 24 个归档桌面笔记目标按同一 Tauri 规则保持删除。

冲突清单外的 178 个自动合并重叠已按子系统复核，在不涉及 Prism 分歧处接受上游内容；base 中全部 173 个带 `PRISM-DIVERGENCE` 标记的文件仍存在于 HEAD，rc.2 同时改动的 13 个此类文件保留其分歧。按顶层统计的重叠如下：

| 顶层 | 路径数 |
|---|---:|
| `packages/` | 75 |
| `.agents/notes/implemented/` | 39 |
| `docs/` | 39 |
| `scripts/` | 14 |
| 根文件 | 7 |
| `apps/` | 4 |
| **合计** | **178** |

### S2.5 验证记录

| 检查 | 结果 |
|---|---|
| `pnpm run typecheck` | 通过 5/5（最终 HEAD）。 |
| `pnpm run build` / `pnpm run build:check` | 通过 10/10 / 2/2。 |
| `pnpm run test:docs` | 最终通过 22/22。 |
| `pnpm run doc-sync` | 40 通过 / 4 失败：`docs:build` 与 `tool-catalog` 遭遇 Windows esbuild 临时文件 `Access is denied`（rc.1 已记录同类阻塞，且在 `8977ef7408` 上复现）；`verify-persistence-changes` 因既有 `agent/inbox/spliced` 分叉链失败，已在 `8977ef7408` 上复现；`verify-persistence-formats` 在运行后已修复并通过。 |
| 脚本/单元套件 | 在协调过时的 Prism 标识/路径期望后，`cua-helper`、`release` publish/families、`project-doc-site`、`experimental-package-policy`、`check-workspace-constraints`、`verify-product-use` 通过。 |
| rc.2 包套件 | `computer-use` 5 个重文件串行 252/252；`ui-session-panel` 63/63；合并包运行 2165 通过并重跑超时项；`prism-meeting` 客户端页面 3 失败/33 通过，已在 `8977ef7408` 上复现。 |
| 插件套件 | `prism-memory` 243/243（新增无 LLM 挂载测试）、`prism-guardrails` 244/244（含 4 个构建态能力 e2e）、`prism-pocket` 路由/准入 17/17（真实 WebServer）、`prism-search` 73/73 + 构建 + 冒烟、`prism-team` 19/19、`prism-browser` 类型检查通过。 |
| 运行时/配置/导入 | `profile-mcp` 14/14、`cua-mcp.expected.e2e` 1/1、`session-import` 冷列表标题 1/1、web-app/profile 合并 105/105 通过；`prism-core/lib/types/commands.js` 与 `prism-team/lib/index.js` 构建态导入通过；`PrismMemory` 无 LLM 测试通过。 |
| 浏览器 | `context-menus.e2e.ts` 36/36、`rail-search-expand.e2e.ts` 1/1、临时活动折叠浏览器检查 1/1 通过。 |
| 桌面 | 运行时打包通过（win/x64、Node v24.24.0、13 个插件、dshCli 为真）；`smoke-bridge.mjs` 通过；构建 Windows NSIS 安装包 `Prism Agent_0.2.3-alpha.2_x64-setup.exe`（141,165,915 字节）与 `.sig`，NSIS 输入预算通过；产物保留在工作树之外。macOS 构建与原生签名 CUA helper 校验未在此 Windows 主机运行。 |
| 额外 hygiene 诊断 | `pnpm run hygiene` 16 通过 / 19 失败；未触碰的 fork 基线策略约束已在 `8977ef7408` 上复现（代表性的 `constraints` 失败）；未声称其通过，也不在要求的验收矩阵内。 |

## [S3] 范围

- 范围内 —— 集成固定的 rc.2 内容，保留 Prism 行为，协调依赖，重建派生产物并验证受影响的路径。
- 范围外 —— 合入 master、发布、清理工作树和无关的依赖升级。

## 任务

- [x] T1 将 Prism rc.1 与 master 整合（完成于 `8977ef7408`）。
- [x] T2 在整合基线上演练固定 rc.2 增量并记录冲突、重叠与待恢复路径复核计划（覆盖 S2.1）。
- [x] T3 应用 rc.2 内容并协调实现、桌面/发布工作流、清单与保留的笔记历史（覆盖 S2.2、S2.4）。
- [x] T4 重建保留的生成物、核对退役产物与链接，并执行验证矩阵（覆盖 S2.2、S2.3、S2.5）。
- [x] T5 完成独立评审并解决发现的问题（覆盖 S4）。

## [S4] 验收

- [x] 已记录固定上游提交/树、Prism 祖先关系以及全部 172 个冲突、57 个恢复路径、8 个 frame-forwarding 恢复与 178 个自动重叠的处置；既有归档笔记 blob 完整，悬空引用检查通过。
- [x] 已记录 Windows Tauri 安装包、桥接冒烟、浏览器检查与 Pocket 路由检查；已说明 macOS 与签名辅助程序的平台限制。
- [x] 已记录运行时与插件结果，包括构建态导入、Browser 客户端类型、无 LLM 的 Memory 与导入会话标题读取。
- [x] 已记录仓库/生成器检查及在 `8977ef7408` 上复现的基线既有失败；交付前的独立评审关键发现已解决。

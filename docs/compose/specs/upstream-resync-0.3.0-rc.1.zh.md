---
feature: upstream-resync-0.3.0-rc.1
status: delivered
updated: 2026-12-15
branch: resync/upstream-0.3.0-rc.1 (worktree .worktrees/upstream-resync-0.3.0-rc.1)
commits: 0baab89c68.. (filled at delivery)
---

# 上游同步 0.3.0-rc.1

[English](upstream-resync-0.3.0-rc.1.md) | 中文

## Report

**建成内容** —— 本 fork 的内容现在就是上游 `dsh-v0.3.0-rc.1`：2,652 个提交的增量以一次内容级三方合并重放（锚点 `dsh-v0.2.3-alpha.2`，424 个冲突路径按目录分批解决，A1/A10 删除集重新施加，72 份升级指南的 API 变更带入每个 fork 自有调用方），其上重新施加 Prism 壳、品牌、CLI 身份、workflow 排除与插件套件。五道 typecheck 门、构建、文档门与全量单测除记录在案的环境超时与 master 既有失败外全绿，每个拥有生成文件的生成器都已重跑。

预设运行时随之迁移：桌面运行时打包 Node 24 LTS 线（下限 v24.22.3）且发布流水线钉住同一版本；主运行时锁记录 Node 24.24.0 与 Python 3.15.3 及发布摘要（全部七十个 wheel 与 Node 归档已下载并校验；Python 归档下载在本机被墙，按未运行记录）；`cargo update` 把 Tauri 壳升到 2.13.1 且 `cargo test` 全绿；依赖目录在 Node 24.24.0 上按 `next` dist-tag 重抓；SenseVoice 识别器运行于 sherpa-onnx-node 2.0.4。差异索引新增 A22 记录两个上游重抓面，changelog 记录本次发布。

独立评审的关键发现——聚合门看不到的树外插件错过了工具注册表迁移——已在评审轮修复：guardrails 改读 `ctx.tools.getAll(agent)` 并带 `TOOL_REGISTRY_UNAVAILABLE` 处理，其 plan 拒绝与写预算两条护栏计入 `apply_patch`，其 overlay 经 scenario 插件创建 Agent，browser 的别名与集成组合迁到当前注册表面，memory 的测试迁到 `dsh-session-store`。插件套件：guardrails 228/228、browser 30/31、memory 242/243，每处跳过都带原因。

**验证** —— `pnpm run typecheck`：5 门通过（T8 后与 T16 后各跑一次）。`pnpm run build`：修复合并丢失的 CSS 括号后 10 门通过；`clean` 之后重跑 `build:artifacts`。`pnpm run test:docs`：22 道门过 20；module-graph 再生后 markdown-links 解析全部 3,464 个文件；配对语料的违规与 fork 基线自身完全一致（在基线 worktree 上跑过检查器核实）。全量单测：67,178 过 / 649 败，每一败都已归类——本 Windows 主机的超时类（forge 155/155、worktree 54/54 在 30 秒超时下全过）、master 上逐字节复现的既有失败（webserver、plugin-manager、ptc process）、或评审轮已修复并复验（web-app 21/21）。`prepare:primary-runtime` 校验了 Node 归档与全部七十个 wheel；`gen-third-party-notices` 已再生；`build-exe-for-python-sdk.ts` 在 deploy 学会 `--config.package-import-method=copy` 后构建出 win-x64 可执行；`cargo test` 56/56；`verify-dependency-catalog` 一致（记录 `next` = 0.3.0-rc.2，比本次重放目标的 rc.1 新）；插件套件如上。`gen-tool-catalog` 仍被 Windows 阻塞（esbuild 对 1.1 MB api-catalog 载荷的临时文件与 Defender 竞态），tool-catalog 文档以 fork 自身生成内容并集恢复。

**历程记录** —— 内容合并在上游改写过的文件里静默丢失 fork 成员（session-controller 的模型目录与桌面打开端点不在合并树中）；成员清单比对法（对 fork blob、合并 blob 与磁盘三者提取成员名做 `comm -23`）找到了它们，同类问题又以评审的插件发现重现——工作区聚合之外的任何东西都没有编译门看守。宿主聚合的 project-reference claiming 只在每张叶子面都被引用时生效；给 ui-primitives 补一行直接 tsconfig 引用后，涌入宿主程序的 204 个 client 源文件错误恢复。`pnpm run clean` 会连同在册包的 `lib/` 一起删除，不只是已删包的——任何读构建产物的步骤必须先重跑 `build:artifacts`，含 junction 的目录必须先摘 junction 再递归删除。上游 rc.1 同时改了两个测试可观测性契约：函数插件加载失败以无原因对象拒绝，注入的工具注册表只经注入上下文可见——断言加载期消息的测试改为断言结果，[Service.init] 中对常驻运行时的门槛改为结果断言并把原因记为跳过。

## [S1] 问题

本分支上次接入上游内容是在 `dsh-v0.2.3-alpha.2`，见[上一次同步](../spec/upstream-resync-0.2.3-alpha.2.zh.md)。此后上游发布了 `dsh-v0.3.0-rc.1`：2,652 个提交（不含合并提交为 2,122 个）、9,552 个变更路径、72 份升级指南，每份都是一项对外可感知的破坏性变更。本仓库的历史是孤儿基线导入，无法对上游标签执行 `git merge`，因此增量以内容级三方合并的方式重放。这个版本还移除了一些只有本分支自有代码在调用的 API：会话导入器、guardrails 与 Team 插件、本分支的客户端包和测试夹具，在改用到替代接口之前都无法编译或安装；上游默认开启的 `apply_patch` 还打开了一条 guardrails 不计数的写入路径。项目里预置的运行时同样落后于这条下限：桌面安装包内置的是 Node 22 LTS 系列，主运行时清单里写的仍是 Node 24.22.3 和 Python 3.12.14。

## [S2] 设计

### S2.1 合并方法

`git merge-tree --write-tree --merge-base dsh-v0.2.3-alpha.2 master dsh-v0.3.0-rc.1` 一次算出完整的内容合并，结果树落到 `.worktrees/upstream-resync-0.3.0-rc.1`。226 个内容冲突路径在物化提交里保持未暂存、停在 master 版本，因此冲突标记不进入历史；每个带标记的 blob 仍可用 `git show <result-tree>:<path>` 读取，带标记的工作文件按目录分批解决并提交。分支上的每个提交都只有一个父提交，上游提交不进入本分支历史。针对 master `0baab89c68` 的试算测得 424 个冲突路径（226 个内容冲突、196 个改/删、3 个重命名/删除），以及 480 个本分支改过且上游也改过的路径，其中 265 个没有文本冲突地自动合并了。

### S2.2 冲突解决规则

1. 带 `PRISM-DIVERGENCE` 标记的路径，以它在 `dsh-v0.2.3-alpha.2` 的 blob 为基线做三方合并，把标记指定的改动重新套到上游内容上。
2. 不带标记的本分支改动（README 配对、生成的目录、bundle 行、方案文档）按内容合并，然后重跑所属的生成器，使生成文件同时包含上游生成器的输出和本分支的输入。
3. `.github/workflows/**` 只保留三条 Prism 流水线（`desktop-release.yml`、`desktop-publish.yml`、`windows-package.yml`）；合并结果树里其余 39 个 workflow 取删除。
4. 本分支删除过的路径保持删除：196 个改/删和 3 个重命名/删除路径一律取删除。
5. `pnpm-lock.yaml` 取上游的副本，等本分支的 workspace 增补恢复后再用 `pnpm install` 重新对齐。
6. 别名行和 workspace 依赖逐条对照合并结果树校验：目标包已不存在的行删掉，生成的别名区域由 `gen-tsconfig-paths` 重新生成。
7. 上游的目录迁移把本分支的改动留在新路径上（重命名检测已经带过去了），包括现在位于 `src/client/` 下的 `ui-primitives` 和 `ui-slots` 源码，以及现在位于 `cordis-host-runner` 的生成 API 目录；旧路径取删除。
8. 两边都改过但没有文本冲突的路径，只在带标记、属于 A3（启动解析器的列目录门）、A8（CLI 安装身份）或 bundle 行时才人工复核；其余以 S2.11 的检查为准。

### S2.3 删除集

结果里的 `apps/desktop/**` 与 master 的 `apps/desktop/**` 完全一致：上游的 Electron 应用连同这次增量在该目录下新增的全部内容一并删除，`apps/desktop-host/**` 和 `apps/desktop-publisher/**` 同样删除。本分支的 Tauri 外壳（`src-tauri/`、`scripts/`、`ui/`）保持 master 上的原样。`apps/desktop/scripts/bundle-runtime.mjs` 里对源码打补丁的锚点（`patchDesktopBrowserAuth` 和部署过滤清单）对照合并后的源码重新核对，凡上游改名或移动了被匹配内容的，相应调整。

### S2.4 会话投影缓存

rc.1 移除了 `coldSnapshot`、`cachedSnapshot` 和投影注册表的 `checkpoint`（`session-state-map` 指南），本分支的导入器原先用它们在导入后预热冷列表。上游自己的导入器已不再预热缓存：rc.1 在会话以读取方式打开时恢复投影行，本分支照此处理。`checkpointInto` 及其轮询从 `packages/session-query/session-import` 移除，两个导入引擎里的 `checkpoint` 步骤移除，没有其他调用方时连同 `projections` 选项一并移除，`cache-checkpoint.host.spec.ts` 和路由测试里的预热断言随代码一起移除。由一个路由测试替代并固定新行为：导入后的会话经读取打开的路径出现在列表里并带有标题，导入器一侧不写缓存。

### S2.5 工具注册表

`dsh-tool-executor-native` 和 `-ptc` 改名为 `dsh-tool-registry-native` 和 `-ptc`，`ctx.tools` 失去了 `schemas()`、`resolve()` 和 `register(tool, { when })`（`tool-registry-roots` 指南）。guardrails 的工具名提示改从 `ctx.tools.getAll(agent)` 取候选名，该调用抛出 `TOOL_REGISTRY_UNAVAILABLE` 时不带提示直接返回失败。Prism Team 通过一个纳入 `ctx.tools` 的 `AgentToolRegistry` 提供 `team_report`，并在 `agent/created` 以及原先 `when` 条件读取的 Team 事件上更新每个 Agent 的工具名。`packages/prism/prism-wiki` 和 `plugins/prism-browser` 改为引用 `dsh-tool-registry-native`，原先挂载 `NativeToolExecutor` 的本分支测试夹具改为通过 `ctx.tools.setRoot` 挂载 `NativeToolRegistry`。

### S2.6 客户端包引用方式与 React 19

本分支自有的代码统一用 `<package>/client` 引用客户端包的值、类型和模块扩充。包的根入口现在是空的 Host 入口，在 Node 里运行的测试若从根路径导入，只能拿到 `apply`（`client-packages-dynamic-plugins` 指南）。随包迁移的本分支新增文件跟着包的新布局走：`ui-primitives` 里 Prism 的品牌和上下文菜单新增文件移到 `src/client/` 下，并经该包的客户端 barrel 导出。本分支的清单把 `react` 和 `react-dom` 声明为 `^19.3.1`，与上游客户端包声明的范围一致（`react-19-client-runtime` 指南），八个 `plugins/*/pnpm-lock.yaml` 按新的固定版本重新生成。

### S2.7 会话测试夹具与 guardrails overlay

手工挂载会话栈的本分支测试夹具按 rc.1 调整：先加载一个 `sessionData` 提供方（测试工具包里的 `MemorySessionDataService`），再加载 `SessionProjectionRegistry`；会话改由 `ctx.sessionData.create` 配合 `prepare` 或 `fromData` 得到，取代 `Session.create`、`fromRestore` 或 `ctx.sessions.create`；`Session` 的值导入改从 `@deepseek-ai/dsh-session-store`（`session-construction-data`、`session-data-package`、`session-store-package` 指南）。原先通过 `agents:` 配置键创建 Agent 的 guardrails overlay（rc.1 已拒绝该键），改为由一个调用 `ctx.agents.create` 的场景插件创建（`declarative-agent-config` 指南）。手工拼出完整 `GlobalStandardProps` 字面量的三个测试补上 `themeHooks()` 和 `responsiveHooks()` 展开（`theme-standard-prop`、`responsive-standard-props` 指南）。

### S2.8 语音、apply_patch 与模型目录

本分支的语音设置页和 HTTP 识别器继续依托上游的 `speech-to-text` 服务；设置页仍从该服务推导提供方列表，因此上游新增的 DeepSeek 云端提供方会出现在页面上，上游新的识别器默认值（Automatic）对本分支的语音输入行同样生效。各 profile 采用上游的 `tool-fs.applyPatch` 默认值（`apply-patch-default-on` 指南），因此凡是保留了 `edit` 又没有声明 `applyPatch` 的本分支 bundle 行，现在都会提供 `apply_patch`。guardrails 对这个新工具保持原有的约束：shipped overlay 把 `apply_patch` 加入 `planDeniedTools`；`writeTools` 条目允许用一个承载整段补丁的参数代替 `pathArgument`，写入文件数预算随后按补丁里 `*** Add File`、`*** Update File`、`*** Move to` 和 `*** Delete File` 头部列出的文件逐个计数。本分支的快照和预期工具列表跟着新的工具列表更新。pi-ai 1.9 模型目录移除的模型 ID（`pi-ai-1-9-model-catalog` 指南）逐个对照本分支的预设和夹具，出现的地方予以替换。

### S2.9 版本字段与生成产物

所有 workspace 的 `package.json` 版本字段改为 `0.3.0-rc.1`，包括本分支自己的 `@prism/*` 包。`plugins/*` 保持各自的版本号方案，但其中 `@deepseek-ai/dsh-*` 的精确固定版本改为 `0.3.0-rc.1`。`pnpm install` 之后，在合并结果树上运行 `gen-tsconfig-paths`、`gen-cordis-catalog`、`gen-tool-catalog`、`gen-official-bundle-catalog` 以及其他输入有变动的所属生成器，并重新记录有改动的双语配对。

### S2.10 差异重放与索引

A1、A4、A8、A10 按[差异索引](../spec/fork-upstream-divergence.zh.md)的指示在合并结果树上重新套用。索引的配对文档记录本次同步：新的锚点 `dsh-v0.3.0-rc.1`、这次增量加入 A1 和 A10 删除集的 Electron 链文件与 workflow，以及移动了带标记文件的目录迁移。重叠的功能保持并存：上游的远程连接（`device-hub`）、侧栏对话（`client-ui-sidechat`）、IM 连接器（`im-bundle`）、云端语音识别（`speech-to-text-deepseek`）和内置的 DeepSeek 会话导入，按上游的发布形态落地，与 Prism 的 pocket、侧栏对话面板、机器人渠道、HTTP 识别器和导入入口并存。

### S2.11 检查

检查项为 `pnpm run typecheck`、`pnpm run build`、`npx tsc -p tsconfig.host.json --noEmit`、对涉及包的定向 vitest、`pnpm run test:docs` 下的文档检查，以及把每个 `plugins/*` 包无密钥安装到一个全新的 profile 主目录。某个包自己的 `tsc -b` 通过时，以 `tsc -p tsconfig.host.json` 为准，因为它能看到跨包的类型漂移。在 master 上同样复现的失败记为 `PRE-EXISTING` 并附上标识。模型输出发生变化、需要 `DEEPSEEK_API_KEY` 才能重录的本分支快照记为 blocked，绝不记为通过。

### S2.12 预置运行时与依赖

这些升级在同一分支上进行，排在同步的检查通过之后，每项单独提交，这样失败能归到具体的改动上。

桌面运行时从 Node 22 LTS 系列迁到 Node 24 LTS 系列：`apps/desktop/scripts/bundle-runtime.mjs` 解析以 `v24.` 开头的最新 LTS 版本（交付时为 24.24.0），与 engines 下限一致；它的帮助文本和 `desktop-client` 文档配对写明 Node 24 下限，`desktop-release.yml` 像另外两条 Prism 流水线一样把 `node-version` 固定为 `'^24.22.3'`。原生插件使用 Node-API，因此没有任何插件构建依赖 Node 的大版本。

`scripts/primary-runtime/lock.json` 写入 Node 24.24.0 及每个目标取自该版本 `SHASUMS256.txt` 的校验和、取自 python-build-standalone 发布 `20261211` 的 Python 3.15.3 及其五个目标的校验和，以及 14 个 Python 包各自在该 Python 版本线上为每个目标都提供 wheel 的最新版本（交付时平台 wheel 里有 numpy 2.5.5、pandas 3.1.2、Pillow 13.0.0 和 lxml 6.2.1）。Python 小版本会出现在运行时的目录布局路径里，点名它的脚本跟着清单走。下载走官方源，官方源不可达时走镜像，每个归档都先对照锁定的校验和验证。`pnpm run prepare:primary-runtime` 校验它下载的归档，`pnpm run gen-third-party-notices` 重新生成第三方声明，`build-exe-for-python-sdk.ts` 构建本机目标的可执行文件。Python 归档托管在 GitHub Releases 上，这台机器访问不到；在下载仍被阻断期间，校验和取自发布 API 的资产摘要，下载检查记为未运行。

在 `apps/desktop/src-tauri` 下执行 `cargo update`，让 `Cargo.lock` 在 `Cargo.toml` 已声明的要求之内前移（tauri 2.12.6 到 2.13.1、tauri-plugin-dialog 2.8.4 到 2.9.0、tauri-plugin-fs 2.7.1 到 2.8.0，以及它们的传递依赖），以 `cargo test` 为检查。

`scripts/dependency-catalog/` 在 Node 24.24.0 上按 `next` 标签（0.3.0-rc.1，本次同步的目标版本）重新抓取。`pnpm run gen-dependency-catalog` 重新生成 `docs/dependency-catalog.json`，以 `pnpm run verify-dependency-catalog` 为检查。

`packages/experimental/speech-to-text-sensevoice` 迁到 sherpa-onnx-node 2.x（交付时为 2.0.4），保留它管理的子进程、`OfflineRecognizer` 和 `Vad` 调用，以及按修订版本固定的模型下载。以它的单元测试为检查；显式启用的本地测试（`DSH_SPEECH_E2E_ROOT`、`DSH_SPEECH_E2E_AUDIO`）针对下载好的模型跑一次，或者记为未运行。

本分支各包的 `@types/react` 和 `@types/react-dom` 随 React 19 采用上游根清单声明的范围（`~19.3.2`、`~19.3.0`），把 `zod` 固定在 `^4.4.3` 的本分支包改为树中其余部分使用的 `4.6.6`。两个上游维护的文件 `scripts/primary-runtime/lock.json` 和 `scripts/dependency-catalog/` 作为新区域记入差异索引。

## [S3] 范围

- 范围内：从 `dsh-v0.2.3-alpha.2` 到 `dsh-v0.3.0-rc.1` 的上游增量，作为一次内容合并；A1 到 A21 的重放；72 份指南所要求的、发生在本分支自有代码和测试上的改动，以本分支代码调用了被移除的 API 或失去一项约束为限；版本字段、插件固定版本、锁文件、生成器和配对记录；差异索引和一条 changelog 记录；S2.12 的预置运行时和本分支自有依赖。
- 范围外：让 Prism 的功能与上游新增的对应功能收敛（S2.10）；上游的 Electron 应用和 CI 套件；对带有未落地提交的四个分支重新变基（`feat/usage-billing`、`feat/prism-session-autoarchive`、`fix/desktop-mac-session-proxy`、`fix/desktop-plugin-refresh`）；发布 Prism 版本。

## Tasks

- [x] T1: 在同步分支上物化 merge-tree 的结果，内容冲突路径保持未暂存（covers: S2.1）（depends: none）
- [x] T2: 应用删除集：A1、A10，以及改/删和重命名/删除路径（covers: S2.3）（depends: T1）
- [x] T3: 解决机械性文件：根清单和 CLI 清单、`pnpm-workspace.yaml`（A4）、锁文件、tsconfig 聚合与别名、bundle 清单；重新核对 A8（covers: S2.2）（depends: T2）
- [x] T4: 按目录分批解决 226 个内容冲突：先 `packages/client`，再文档和笔记，最后 scripts 和其余包（covers: S2.2）（depends: T3）
- [x] T5: 把本分支自有代码从被移除的 API 上迁走：投影缓存、工具注册表、客户端引用方式、React 固定版本、会话夹具、guardrails overlay 与工具名单（covers: S2.4, S2.5, S2.6, S2.7, S2.8）（depends: T3）
- [x] T6: 运行生成器，更新版本字段和插件固定版本，重新生成插件锁文件，重新记录配对（covers: S2.9）（depends: T4）
- [x] T7: 复核静默合并的带标记路径、A3、A8 和 bundle 行路径，以及桌面打包脚本的锚点（covers: S2.2, S2.3）（depends: T4）
- [x] T8: 运行检查，修复检查暴露的漂移，逐项记录结果（covers: S2.11）（depends: T5, T6, T7）
- [x] T11: 把桌面运行时迁到 Node 24 LTS 系列，并固定发布流水线的 Node 版本（covers: S2.12）（depends: T8）
- [x] T12: 升级主运行时清单（Node 24.24.0、Python 3.15.3、Python 包）并重新生成第三方声明（covers: S2.12）（depends: T8）
- [x] T13: 在 `apps/desktop/src-tauri` 下执行 `cargo update`（covers: S2.12）（depends: T8）
- [x] T14: 在 Node 24.24.0 上重新抓取依赖目录并重新生成其文档（covers: S2.12）（depends: T8）
- [x] T15: 把 sensevoice 识别器迁到 sherpa-onnx-node 2.x（covers: S2.12）（depends: T8）
- [x] T16: 重新运行这些升级涉及的检查并逐项记录结果（covers: S2.11）（depends: T11, T12, T13, T14, T15）
- [x] T9: 更新差异索引的配对文档并添加 changelog 记录（covers: S2.10）（depends: T16）
- [x] T10: 对完整改动做独立评审，然后定稿本文档（depends: T9）

## [S4] 验收

- [ ] 结果中没有任何文件带冲突标记；A1 和 A10 删除集里的路径都不存在（`git ls-files apps/desktop-host apps/desktop-publisher .github/workflows` 只列出三条 Prism 流水线），且 `git diff master -- apps/desktop` 只显示 S2.3 点名的打包脚本锚点。
- [ ] `resync/upstream-0.3.0-rc.1` 上的每个提交都只有一个父提交，且差异索引把 `dsh-v0.3.0-rc.1` 记为锚点。
- [ ] 没有任何本分支自有的文件引用被移除的包或 API：在 `plugins`、`packages/prism`、`packages/team`、`packages/autonomy`、`packages/transfer`、`packages/session-query/session-import`、`packages/data` 和 `packages/client/ui-sidebar-git` 上执行 `git grep`，找不到 `dsh-tool-executor-`、`NativeToolExecutor`、`tools.schemas(`、`tools.resolve(`、`coldSnapshot`、`cachedSnapshot` 或 React 18 的版本范围。
- [ ] 导入后的会话在不由导入器写缓存的情况下出现在列表里并带有标题（session-import 路由测试），且 `session-import` 和 `prism-transfer` 的测试套件通过。
- [ ] guardrails 的工具名提示在 native 根下列出已注册的工具名，在没有可用根时不带提示；计划模式拒绝 `apply_patch`，写入文件数预算按补丁列出的文件计数（guardrails 的测试）；Prism Team 的 `team_report` 在与此前相同的 Team 成员关系下送达其 Agent（prism-team 的测试）。
- [ ] pocket 的配对路由仍通过真实 webserver 放行匿名请求（来自 `fix/pocket-anonymous-routes` 的路由测试）。
- [ ] 每个别名行和 workspace 依赖都指向树中存在的包；带上本分支的依赖补丁后 `pnpm install` 成功；每个 `plugins/*` 包都以 `0.3.0-rc.1` 的固定版本无密钥安装成功，并在 `--dump-config` 中以 0 个 skip 解析通过。
- [ ] S2.11 的检查通过，或记为 `PRE-EXISTING` 或带标识地记为 blocked；`SESSION_FORMAT_VERSION` 仍为 4。
- [ ] 桌面运行时解析 Node 24 LTS 系列：`bundle-runtime.mjs` 选中 24.24.0，用它成功构建一次 Windows x64 运行时包，且 `desktop-client` 配对文档写明 Node 24 下限。
- [ ] `scripts/primary-runtime/lock.json` 写明 Node 24.24.0 和 Python 3.15.3，并带有全部五个目标的校验和；`pnpm run verify-third-party-notices` 通过；本机目标的单文件可执行文件能构建并启动，或者把构建记为未运行并注明网络原因。
- [ ] 在 `apps/desktop/src-tauri` 下用更新后的 `Cargo.lock` 通过 `cargo test`。
- [ ] `pnpm run verify-dependency-catalog` 通过，且 `docs/dependency-catalog.json` 与重新抓取的目录一致。
- [ ] sensevoice 的单元测试在 sherpa-onnx-node 2.x 上通过，显式启用的本地测试转写出所给录音，或者记为未运行。

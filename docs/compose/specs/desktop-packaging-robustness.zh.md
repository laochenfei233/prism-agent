---
feature: desktop-packaging-robustness
status: delivered
updated: 2026-12-06
branch: feat/desktop-packaging-robustness
commits: 44cc706959..fa340ed729
---

# 桌面打包健壮性（密闭缓存 + NSIS MAX_PATH）

[English](desktop-packaging-robustness.md) | 中文

## Report

**构建内容** — 桌面打包不再依赖仓库之外的写入，Windows 安装器构建对路径长度免疫。`bundle:runtime` 把 bundled npm 的下载缓存、pnpm 引导 prefix、Node 发行包归档与终端检查器下载全部收进 gitignore 的 `apps/desktop/.packaging/`，不再向 `runtime/` 写入任何东西（开头的 `.tmp` 清理已删除，运行时树天然干净）。新增的 `apps/desktop/scripts/build-desktop.mjs`（接在 apps/desktop 的 `build` 脚本上）经 `C:\p-rt` junction 与 Tauri 配置覆盖层（`{"../runtime": null, "C:/p-rt": "runtime"}`——null 在 tauri 深合并规则下移除基础条目）暂存 `runtime/`，打包后两者一并删除；当存在新产出的安装包时，把无密钥的更新器签名失败按文档口径处理，任何 NSIS 输入超过 240 字符时构建直接失败。打包器同时从部署闭包剪除检查器的 `lib/devtools/**/*.md` 描述模型（240 个文件）。

**验证** — `bundle:runtime` 期间把 `npm_config_cache` 指向一个拒绝写入的目录：退出码 0，探针目录保持为空，`.packaging/npm-cache` 出现 `_cacache`，`runtime/` 无 `.tmp`/`_logs`/npm-cache 残留。部署闭包自己的 `dsh web` 在 127.0.0.1:38099 启动并服务，启动日志零 inspector/devtools 字样。`npm run build` 产出 `Prism Agent_0.2.3-alpha.2_x64-setup.exe`（162 MB），脚本内门禁报告 `1 NSIS script(s) within 240-character inputs`；最长的 NSIS 输入实测 160 字符（原为恰好 260）。连续两轮 `bundle:runtime` + `build` 均退出 0。只读缓存验收用环境变量替换完成，而非对用户真实缓存改 ACL——bundled npm 的 `--cache` 旗标压过 `npm_config_cache`，证明等价且不碰用户机器。

**历程记录** — spec 的覆盖层设计假设 tauri 把配置覆盖合并压在基础 resources 映射之上；tauri-cli 2.12.6 实际对对象映射做深合并，第一次 junction 构建仍死在原 `..\runtime` 路径上（`installer.nsi` 里两种前缀各 21,824 条 File 行）。null 值的覆盖键会移除基础条目，即为修复。— 按错误消息匹配无密钥签名退出的方案从未生效（`stdio: 'inherit'` 下 tauri 输出进不了抛出的错误对象）；检测 `bundle/nsis` 下新产出的安装包 exe 是稳健等价物，因为只有完成的打包才会留下它。— 启动门禁暴露三个与本剪除无关的既有失败（mcp-manager 的 node 内部 ESM 竞态 `path-key`；spill-local 向 `%TEMP%` `EPERM mkdtemp`，独立佐证 S1 的环境拦截；prism-team 导入闭包导出映射里没有的 `dsh-commands` 子路径）。— 当前树 manifest 播种 13 个 bundle：`prism-meeting` 与 `prism-wiki` 是无 `tsdown.config.ts` 的独立包，打包器按设计 WARN 跳过；spec 里的「15」反映的是编写会话时的 checkout。— 评审轮：`runTauri` 曾无条件经 `cmd.exe` 路由，破坏了文档承诺的非 Windows 直通；现按平台分流，暂存步骤的预清理同时迁移旧版打包器可能留下的运行时树残留。

## [S1] 问题

当前依赖树下，Windows 打包有两处确定性失败：

1. **bundled npm 写缓存必 EPERM。** `deployDsh` 用 bundled npm 引导 `pnpm@11.7.0`（`execFileSync(nodeExe, [npmCli, 'install', ..., '--prefix', scratch, 'pnpm@11.7.0'])`，`apps/desktop/scripts/bundle-runtime.mjs:288`）。这个 npm 进程写任何下载缓存都失败：`EPERM: operation not permitted, mkdir '<cache>\_cacache\tmp'` 与 `EPERM ... _logs`——默认用户缓存和全新 Temp 目录都一样；而 (a) 同一个 `runtime/node/node.exe` 直接调用时执行同样的 `mkdirSync` 成功，(b) 用户级 npm 完成同样的 install 到同样的 prefix 仅需 9 秒。拦截属于环境性质（杀软 / 受限进程树往用户/Temp 树写入），所以打包管线**不能依赖**工作区之外的写入。次生危害：把缓存指进 `runtime/.tmp` 能躲过 EPERM，但会把 npm 调试日志漏进打包树，makensis 随即在一个 `_logs/*-debug-0.log` 文件上失败。

2. **makensis 在展平运行时的深层文件上撞 MAX_PATH。** `tauri build` 的 NSIS 步骤确定性失败：`File: failed opening file "...\src-tauri\..\runtime\prism\node_modules\@deepseek-ai\dsh-experimental-inspector\lib\devtools\models\issues_manager\descriptions\selectElementAccessibilityInteractiveContentAttributesSelectDescendant.md"`（`Error in script ... installer.nsi`）。resources 声明 `{ "../runtime": "runtime" }`（`apps/desktop/src-tauri/tauri.conf.json:66`）把每条 NSIS 输入路径渲染成 `src-tauri\..\runtime\...`；这个前缀加展平闭包，使最深文件**恰好 260 字符**，而 makensis 打开输入不带 `\\?\`，MAX_PATH 直接杀死打包。`flattenNodeModules` 现在展平 3136 个包，未来任何更深的依赖都会再次弄坏安装器构建。文件属性正常；失败纯粹是路径长度。

值得一句文档说明的表象困扰：配置了 updater 插件后，`npm run build` 在 NSIS 已成功之后以 `A public key has been found, but no private key` 结尾——安装包本身有效；缺 `TAURI_SIGNING_PRIVATE_KEY` 只影响 updater 的 `.sig` 附件。

## [S2] 设计

### S2.1 密闭打包草稿区（`apps/desktop/.packaging/`）

- 一个仓库内部、gitignore 的草稿根：`apps/desktop/.packaging/`。打包期间写的一切都落在这里：npm 下载缓存（`npm-cache/`）、pnpm 引导草稿 prefix（`pnpm-prefix/`）、Node 发行包归档（`node-archive/`）与终端检查器 tarball 草稿。后两项超出最初点名的两个，属同一泄漏类别：失败的运行不得在 `runtime/` 里留下打包残留。
- `deployDsh` 给 bundled npm 的引导步骤显式传 `--cache <packaging>/npm-cache`，并把 scratch prefix 保持在 `<packaging>/pnpm-prefix` 跨次复用（缓存的 tarball 让后续引导可离线）。
- 开头的 `rmSync(runtime/.tmp)` 清理已删除：运行时树里不再有任何打包生成物，NSIS 输入天然干净。
- 明确不选：缓存进 Temp（今天已实证被拦截）、缓存进 `runtime/`（污染 NSIS 输入树，已实证失败）。

### S2.2 makensis 短路径暂存（脚本管理的 junction + 配置覆盖层）

- apps/desktop 的 `build` 脚本改为运行 `apps/desktop/scripts/build-desktop.mjs`，在 Windows 上：
  1. 先清掉上次崩溃可能留下的 junction 或覆盖层，以及旧版打包器可能留在运行时树里的残留（`runtime/.tmp`、`runtime/.wti.tar.gz`、`runtime/plugins/.wti-tmp`）——不清的话，在旧脚本下失败过的 checkout 会把残留再打包进去；
  2. 创建盘根短名 junction——`mklink /J C:\p-rt <repo>\apps\desktop\runtime`（junction 免管理员）并验证可解析；
  3. 写 Tauri 配置覆盖 `src-tauri/tauri.bundle.conf.json`：`{ "bundle": { "resources": { "../runtime": null, "C:/p-rt": "runtime" } } }`；
  4. 以 `tauri build --config src-tauri/tauri.bundle.conf.json` 打包；
  5. 在 `finally` 块里删除 junction 与覆盖文件。
- `../runtime: null` 条目是必需的：tauri-cli 2.12.6 对覆盖层对象映射做深合并，裸 junction 条目会让 `..\runtime` 长路径与 junction 路径一并进入 NSIS 脚本（已验证：两种前缀各 21,824 条 File 行）；按 tauri 的合并规则，null 值键移除基础条目。
- 无密钥更新器签名：tauri CLI 以非零退出但 `bundle/nsis` 下存在新产出的安装包时，运行按文档口径报告无密钥签名结果并继续；更早的失败（cargo、makensis）不会留下安装包，原样重抛。该密钥只为 updater 的 `.sig`/清单附件所需。
- 路径预算门禁：打包后扫描本次写出的每个 NSIS 脚本，任何带引号的 `File` 输入超过 240 字符即失败（`/oname=` 目的地与源路径都查）；一条都没写出也大声失败。
- 实测效果：最长 NSIS 输入从恰好 260 降到 160 字符（为未来依赖增长保留约 100 字符余量）。
- 平台守卫：junction 路径仅 Windows；macOS/Linux 跳过覆盖步骤、`tauri build` 原样运行（无 MAX_PATH）。
- 双保险（S2.2b），已交付：打包器在 flatten 与补丁步骤之后，从部署闭包剪除 `dsh-experimental-inspector` 的 `lib/devtools/**/*.md` 描述模型——240 个文件，即 MAX_PATH 主因。启动门禁通过：部署闭包的 `dsh web` 正常启动，日志零 inspector/devtools 字样。

### S2.3 更新器签名的文档说明

打包文档加一段：没有 `TAURI_SIGNING_PRIVATE_KEY` 时 NSIS 产物依然有效；该密钥只为 updater 的 `.sig`/清单附件所需。已随 junction 暂存流程一并写入 `apps/desktop/README.md` / `README.zh.md`。

## [S3] 范围

- 范围内：`apps/desktop/scripts/bundle-runtime.mjs`、`apps/desktop/package.json` 的 `build` 脚本接线、新增的 `apps/desktop/scripts/build-desktop.mjs`、根 `.gitignore`、覆盖层/junction 生命周期、打包文档。
- 范围外：CI 工作流定义（release 工作流经 tauri-action 打包，不受影响）、macOS/Linux 打包（无 MAX_PATH）、prism 核心/运行时代码、updater 密钥管理本身。

## 任务

- [x] T1: 增加 `.packaging/` 草稿根 + `.gitignore` 条目 + 共享路径常量（依赖：无）
- [x] T2: deployDsh 的 npm 缓存与 pnpm scratch prefix 移入草稿根；删除 `runtime/.tmp` 清理（依赖：T1）
- [x] T3: 打包前 junction + 覆盖层生命周期；`build` 接线并在打包后清理（依赖：无）
- [x] T4: 以启动验证为门禁，从部署闭包剪除 inspector devtools 资产（依赖：无）
- [x] T5: 打包文档补 `TAURI_SIGNING_PRIVATE_KEY` 说明（依赖：无）
- [x] T6: 按 S4 做完整验证（依赖：T2、T3、T4）

## [S4] 验收

- [x] 给 bundled npm 配置不可写缓存（经 `npm_config_cache` 用只读目录替换用户缓存）后，`npm run bundle:runtime` 退出码 0，探针目录保持为空，除仓库与 junction 目标外无任何写入。
- [x] `npm run build` 在当前依赖树上产出 `Prism Agent_0.2.3-alpha.2_x64-setup.exe`；生成的 `installer.nsi` 中不存在超过 240 字符的资源路径（脚本内门禁；实测最长 160）。
- [x] 打包后 `runtime/` 内无 `.tmp`、`_logs`、npm-cache 残留。
- [x] 部署闭包可启动：`dsh web` 启动并服务，被剪除的 inspector 资产不引起启动错误；manifest 播种全部可构建本地插件 bundle 含 `prism-hachimodock`（当前树 13 个——`prism-meeting` 与 `prism-wiki` 是打包器按设计跳过的独立包）。完整装机首启播种仍是装机机手动步骤，与此前一致。
- [x] 连续两轮 `bundle:runtime` + `build` 均成功（草稿复用路径）。

## 已验证事实（2026-12-05 会话证据）

- `EPERM mkdir '<cache>\_cacache\tmp'` 对 bundled npm 复现于默认缓存与全新 Temp 缓存；用 `runtime/node/node.exe` 直接对同一棵树 `mkdirSync` 成功；用户级 npm 装 `pnpm@11.7.0` 到 scratch prefix 仅 9 秒。
- 把 npm 缓存移进仓库工作区（当时的 `runtime/.tmp/npm-cache-ws`）即解除拦截：`bundle:runtime` 完整跑通，本地插件全部就位（manifest 含 `prism-hachimodock`）。
- 该缓存留在 `runtime/.tmp` 时 makensis 打不开打包树里的 `_logs` 调试文件——草稿区必须在 `runtime/` 之外。
- 致命文件经 makensis 路径实测恰 260 字符；junction `C:\p-rt` + resources 覆盖产出安装包（`Finished 1 bundle`，162 MB），随后才因缺私钥在更新器签名步骤报错。编写会话未覆盖合并配置语义；实施发现覆盖层默认做并集，需要 `../runtime: null` 条目（见 S2.2）。

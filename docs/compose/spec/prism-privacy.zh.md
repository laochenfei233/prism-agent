---
feature: prism-privacy
status: delivered
updated: 2026-12-02
branch: feat/prism-privacy
commits: 9c633368be..HEAD
---

# Prism 隐私保护插件与去预览版标识

[English](prism-privacy.md) | 中文

## 交付报告

**交付内容** —— 一个独立插件包 `plugins/prism-privacy`，外加两处客户端文案清理。Bundle Patch 禁用本版本自带的七个遥测行；传输守卫按进程一次性包装 `globalThis.fetch` 与 `node:http`/`node:https` 模块导出，所有存活实例的规则共同生效：拦截遥测域名、环境变量指向的 OTLP 地址与账号通知交互埋点；剥离全部 `x-deepseek-harness-*` 请求头、`dsh_otel_report` 通道头与 `dsh-profile/<name>` UA 标识；移除顶层 `dsh_*` JSON 字段；DeepSeek 搜索端点移除 `ori_question` 并脱敏 `query`。在活跃模型调用上，请求体中承载内容的字符串被替换为由本机盐（持久于 `<home>/.prism-privacy-salt`，权限 0600）派生的 `__PV_<类别>_<HEX>__` 占位符，覆盖 API Key、PEM 私钥、JWT、`Bearer`/`Basic` 凭据、URL 内嵌密码、上下文凭据赋值、JSON 凭据字段、邮箱、中国大陆手机号、带校验码验证的身份证号、内网 IP 与主目录路径中的本机用户名。`llm/stream` 边界在流式正文、思考与工具调用参数中还原全部占位符——流式期间还原完整记号，block-end 整体 JSON 还原；约 45 token 的提示段告知模型原样保留占位符。`/privacy` 命令查看计数，永不输出明文。首页徽标与预览版说明文案随欢迎语改名一并移除。

**验证** —— 在 `plugins/prism-privacy` 下运行 `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts`：36/36 全绿，覆盖 `demo.e2e.spec.ts`（现场演示：全类别真实值对话、线上只见占位符、流式回复跨 7 字符分片全部还原、工具 JSON 还原多行 PEM、跨进程持久盐稳定）， `detect.spec.ts`（识别精度、保险箱稳定性、跨分片流式还原与 JSON 参数中的带引号 PEM 还原）、`guard.spec.ts`（真实 HTTP 录包：身份请求头、`dsh_*` 字段、`ori_question`、域名拦截、双通道环境 OTLP 前缀、通知埋点）与 `apply.spec.ts`（真实 Cordis `LlmRuntime` + 真实 HTTP 端到端：线上只见占位符、流式回复还原真实值、跨重启盐稳定、关闭直通、遥测记录脱敏、请求头剥离）。`tsc -p tsconfig.json --noEmit` 通过；tsdown 构建完成；`verify-md-wrap` 与 `verify-translation-pairing` 在全部新增与修改文档对上通过（`prism-team` README 分歧为 master 既有红灯）。

## [S1] 问题

DeepSeek Harness 默认开启了多条遥测与元数据上传路径，覆盖 DeepSeek 官方 LLM 请求（`dsh_session_log`、`dsh_plugin_packages`、以及包含 `0.2.3-alpha.3` 新增子代理头在内的 `x-deepseek-harness-*` 请求头）、OpenTelemetry 导出器（`session-telemetry-otel`、`desktop-product-telemetry`）、DeepSeek 网页搜索（`ori_question`）、账号通知交互埋点以及 `User-Agent` 中的 profile 标识。社区插件 `scarletkc/dsh-no-telemetry` 通过禁用 7 个固定 row ID 并拦截 `fetch` 解决了基础问题，但在上游改名或新增插件、经由 `node:http`/`node:https` 导出 OTLP、以及对话和工具结果中包含真实密钥或个人隐私信息时仍存在缺口。

此外，`0.2.3-alpha.2` 上游同步合并将无样式的 `hero.preview`（`预览版` / `Preview`）重新带回了 `EmptyHero.tsx` 首页标题旁，首次运行引导弹窗也仍保留 `预览版说明` / `Preview Notice` 与 DeepSeek Harness 0.2 预览阶段文案。

## [S2] 设计

### [S2.1] 多层遥测与元数据阻断

`plugins/prism-privacy` 作为独立插件包落在 `plugins/prism-privacy/` 下（由 `apps/desktop/scripts/bundle-runtime.mjs` 自动构建并随桌面端打包，也可通过 `dsh plugin` / `prism plugin` 独立安装）。它采用三层纵深防御，确保上游改名或新版本新增上报点时不会静默泄漏：

1. **Bundle Patch 层（`cordis.patch.yml`）**：禁用 `deepseek-llm-api-extensions`、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`session-telemetry-otel`、`product-analytics`、`desktop-product-telemetry` 与 `otel`，并插入 `prism-privacy` 宿主插件行。
2. **Cordis 服务与 Waterfall 守卫**：在 `sessionLogDeepSeek` 存在时注册无条件排除谓词；挂载 `session-telemetry/record` 监听，把每条记录的 body 与身份属性占位符替换后再交给任何后端（部署重新开启遥测也不会导出明文）；并在 `llm-pi-ai/request-headers` 清除 `x-deepseek-harness-*` 与 `User-Agent` profile 标识。
3. **宿主网络传输守卫（`globalThis.fetch` + `node:http`/`node:https`）**：同时在 `fetch` 与 `node:http`/`node:https` 上拦截 `blockedHosts`（默认 `deepseeksvc.com`）以及 `DSH_TELEMETRY_OTLP_URL` / `DSH_PRODUCT_ANALYTICS_OTLP_URL` 配置的精确 URL 前缀（覆盖绕过 `fetch` 的 OTLP 导出器）；默认拦截 `POST .../api/v0/users/notifications/events` 交互埋点且不影响账号登录；剥离全部 `x-deepseek-harness-*` 请求头（覆盖 `-user-id`、`-session-id`、`-compact`、`0.2.3-alpha.3` 新增 `-session-type`、`-subagent-parent-session-id` 及未来新增头）、剥离 `x-channel: dsh_otel_report`、净化 `User-Agent` 中的 `dsh-profile/...`、剥离顶层 `dsh_*` JSON 字段，并在 `/v1/tools/search` 中移除 `ori_question` 且对 `query` 执行密钥/PII 脱敏。

### [S2.2] 无降智的可逆密钥与 PII 保险箱

在不向模型侧上传真实密钥与个人敏感信息的同时，保证模型准确理解语义并在回复文本与工具调用参数中自动还原真实值：

1. **本地确定性占位符**：通过本地 32 字节随机盐（`persistSalt` 开启时以 `0o600` 权限保存于 `<home>/.prism-privacy-salt`，绝不上传）以 `HMAC-SHA256(salt, kind + ':' + value)` 派生纯 ASCII 语法安全占位符 `__PV_<KIND>_<8HEX>__`（天然合法于 JSON、URL、`.env`、YAML、Shell 与源码）。磁盘不落盘任何明文密钥映射表；内存双向表在每次外发扫描时按需填充并受 `maxEntries`（默认 `10000`）LRU 上限约束。
2. **高精度分层识别**：
   - **密钥与凭据（默认开启）**：PEM 私钥块、带特征前缀的 API Key（`sk-`、`sk-ant-`、`sk-proj-`、`ghp_`/`gho_`/`ghu_`/`ghs_`/`github_pat_`、`AKIA`/`ASIA`、`AIza`、`xox[baprs]-`、`glpat-`、`hf_`、`npm_`、`pypi-`、`SG.`、`sq0[a-z]{3}-`）、三段式 JWT、`Authorization: Bearer`/`Basic` 凭据、URL 内嵌密码（`scheme://user:PASS@host`）以及上下文凭据赋值（`*_KEY`、`*_SECRET`、`*_TOKEN`、`*_PASSWORD`、`passwd`、`pwd` 与 JSON 凭据字段）。不误伤裸 git SHA、SHA-256 摘要或 UUID。
   - **PII 与本机信息（默认开启，可按类开关）**：电子邮箱（排除 `example.*`、`localhost`、`*.noreply.github.com`）、中国大陆手机号（严格数字边界，不误伤时间戳与 ID）、带 ISO 7064 Mod 11-2 校验码验证的 18 位身份证号、RFC1918 内网 IP（`10.x`、`172.16-31.x`、`192.168.x`，永不脱敏 `127.x`/`0.0.0.0` 回环地址），以及锚定在主目录路径中的本机用户名（`C:\Users\<user>`、`/Users/<user>`、`/home/<user>`，跳过过短或通用名 `root`/`admin`/`user` 等）。
   - **自定义规则**：支持 `customLiterals`（secret 角色动态配置列表）与 `customPatterns`（经校验的正则列表）。
   - **多轮连续性**：已入库的长度 >= 6 的密钥在后续轮次中即使脱离原始键名上下文也会按字面精确复用同一占位符，防止二次泄漏并保持 Prompt Cache 命中。
3. **外发脱敏 + 入站流式还原**：
   - 在 `llm/stream` waterfall 中通过 `AsyncLocalStorage` 包裹每次 `iterator.next()` 标记活跃 LLM 调用，仅调用一次 `next()`（不重复触发 `session-title`、`timeline` 等同级监听）。
   - `globalThis.fetch` 在检测到活跃 LLM 调用上下文时解析 JSON 请求体，仅递归脱敏承载正文的文本字段（跳过 `model`、`id`、`tool_use_id`、`tool_call_id`、`type`、`role`、`name`、`signature`、`encrypted_content`、`media_type`、base64 图片 `data` 及 HTTP 认证请求头）。
   - 入站 `StreamChunk` 按 block 索引维护前缀缓冲器，跨分片 SSE chunk 完整还原 `__PV_<KIND>_<8HEX>__`：`text-delta`/`reasoning-delta`/`TextBlock`/`ReasoningBlock` 还原为原始值；`block-end` 的 `ToolCallBlock.arguments` 经 `JSON.parse` 递归还原所有字符串值后再序列化（异常 JSON 回退转义替换）。参数增量流保持占位符原样——含引号的值若在参数流中途还原会破坏流式 JSON——组装完成的参数在 block-end 整体还原；多行 PEM 私钥或引号因此绝不破坏工具调用 JSON。
   - 通过 `ctx.systemPrompt.section` 注入约 45 token 的精简说明（可经 `injectPromptGuidance` 开关），告知模型 `__PV_*__` 是本地自动还原的真实句柄，应原样保留，避免模型拒答或要求用户重贴密钥。
   - 注册 `/privacy` 命令查看当前防护状态与脱敏/拦截计数（仅展示占位符类别与计数，绝不输出明文密钥）。

### [S2.3] 清理预览版标识与引导文案

- 移除 `packages/client/ui-conversation/src/client/skeleton/EmptyHero.tsx` 中的 `hero.preview` 节点与 `titleGroup` 包装，并从 `packages/client/ui-conversation/src/client/locales.ts` 全部语言移除 `hero.preview`，按 A2 区域标注 `PRISM-DIVERGENCE` 并更新 `skeleton.client.spec.tsx`。
- 将 `packages/client/ui-settings-models/src/client/locales.ts` 全语种的 `welcomeTitle` 与 `welcomeBody` 从「预览版说明 / Preview Notice」（DeepSeek Harness 0.2 预览文案）调整为 Prism Agent 欢迎说明，保持 `WELCOME_NOTICE_VERSION` 不变以免打扰已确认的老用户，并同步更新 `welcome-notice.client.spec.tsx`、`apps/web/tests/scaffold.ts`、`apps/web/tests/onboarding-deepseek-config.e2e.ts` 及 `apps/web/tests/expected/onboarding-deepseek-config/welcome.expected.md`。

## [S3] 范围

- 范围内：`plugins/prism-privacy/`（宿主插件、bundle patch、多语种元数据、图标、中英文 README、构建与测试配置、单元测试 + 真实 HTTP 录包 + 真实 Cordis 集成测试）；`ui-conversation` 首页去「预览版」；`ui-settings-models` 引导弹窗文案与测试更新；分叉索引 `docs/compose/spec/fork-upstream-divergence.{md,zh.md}` 更新。
- 范围外：将主仓同步到上游 `dsh-v0.2.3-alpha.3`（含 React 19 等 1150 次提交）；修改 Tauri 桌面端自动更新地址；除 `dsh-settings` 自动生成的动态配置表单之外的定制前端设置页。

## 任务清单

- [ ] T1：移除首页主视觉「预览版」徽标，调整首次运行引导弹窗文案与对应测试（覆盖：S2.3）（依赖：无）
- [ ] T2：实现 `plugins/prism-privacy` 确定性保险箱、密钥与 PII 识别器、JSON 正文遍历器、流式还原器与动态配置 Schema（覆盖：S2.2）（依赖：无）
- [ ] T3：实现 `plugins/prism-privacy` 遥测/网络守卫（`fetch` + `http`/`https` + Cordis 钩子）、插件入口（`/privacy` + 提示词引导 + `llm/stream`）、bundle patch、图标、多语种元数据与中英文 README（覆盖：S2.1、S2.2）（依赖：T2）
- [ ] T4：为 `plugins/prism-privacy` 编写单元测试、真实 HTTP 录包测试以及真实 Cordis `LlmRuntime` + `SessionTelemetryCoordinator` 集成测试（覆盖：S2.1、S2.2）（依赖：T3）
- [ ] T5：更新分叉索引与双语配对，运行聚焦验证门禁，完成独立评审并收口文档（依赖：T1、T4）

## [S4] 验收标准

- [x] 首页 `HeroShell` 不再渲染「预览版 / Preview」徽标，且 `ui-conversation` 测试通过。
- [x] 首次运行引导弹窗显示 Prism Agent 欢迎文案，不再出现「预览版说明 / Preview Notice」，且 `ui-settings-models` 单元测试通过。
- [x] `plugins/prism-privacy` 可通过 `tsdown` 构建、`tsc --noEmit` 类型检查及全部 Vitest 单元/录包/集成测试。
- [x] 真实 HTTP 录包测试证明：`dsh_*` 请求体字段、`x-deepseek-harness-*` 请求头（含 `0.2.3-alpha.3` 的 `session-type` 与 `subagent-parent-session-id`）、`ori_question` 及 `User-Agent` 中的 `dsh-profile/` 均被清除；`*.deepseeksvc.com` 与环境变量 OTLP 地址在 `fetch` 和 `node:http` 下均被阻断；`session-telemetry/record` 对记录 body 与身份属性做占位符替换。
- [x] 端到端 `LlmRuntime` + HTTP 录包测试证明：密钥（API Key、PEM 私钥、JWT、数据库连接串密码、`.env` 值）与 PII（邮箱、手机号、身份证号、内网 IP、主目录用户名）不会出现在外发 HTTP 请求体中，同一盐值跨轮次/重启保持占位符稳定，且跨分片 SSE 返回的回复文本与工具调用 JSON 参数（含多行 PEM 私钥与引号）均精准还原为真实值。
- [x] 全部新增及修改文档通过 `verify-md-wrap` 与 `verify-translation-pairing` 门禁。

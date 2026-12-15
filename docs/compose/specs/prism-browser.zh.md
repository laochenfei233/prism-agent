---
feature: prism-browser
status: delivered
updated: 2026-12-09
branch: merged into master
commits: 91924e9ea560e59562b6539eb5ff4637fe67fa68..866fa712
---

# Prism Browser：Chrome MV3 扩展与直连 WebSocket 浏览器提供方

[English](prism-browser.md) | 中文

## 报告

**构建内容** — `plugins/prism-browser`（`@prism/prism-browser`），一个树外 Cordis 插件，让 Prism Agent 会话在用户日常使用的 Chrome/Edge 浏览器中操作标签页并保留既有登录态——零原生二进制、零 OS Native Messaging 注册、零 MCP 子进程，且完全不改动 `packages/**`、`apps/**` 或 `pnpm-workspace.yaml`。

Host 半边在 `dsh-host-webserver` 上挂载环回 WebSocket 桥（`/prism-browser/ws`），由专用围栏保护：仅环回 `Host`、仅 `chrome-extension://<32 位 a-p>` 的 `Origin`（多值 header 数组一律失败关闭），以及持久化在 `$DSH_HOME/prism-browser/token`（`0600`，可经 `POST /api/prism-browser/rotate-token` 轮换，轮换会以关闭码 `4001` 关闭现存扩展套接字）的常数时间校验 256 位配对令牌。每个活跃 Agent 经 `SessionBrowserHub` 惰性打开自己的 `channel_epoch`——它同时串行化多步序列（`browser_type` 点击 → 清空 → 输入 → 提交在并发调用间绝不交错），并把通道清理绑定到 `agent.ctx.effect`，销毁会话即释放其租约而不影响其他会话。11 个原生 `browser_*` 工具以静态、缓存安全的 schema 直接注册在 `ctx.tools`；`browser_screenshot` 在视觉模型路由上经 `ctx.attachments.saveImages` 接收 JPEG/PNG 并投影为持久图像内容块（否则为文本诊断），内联 base64 不进入模型可见历史。固定指导注册在 `ctx.systemPrompt`，Web 客户端设置节（`settings.section`，id `prism-browser`，中英双语）显示实时连接状态（浏览器名称/版本、活跃会话、受控标签数）、可遮蔽/可显示的配对 URL（带复制与轮换），以及带三步指引的未打包扩展安装路径。

Chrome MV3 扩展（`extension/`，以未打包方式加载，Chrome 116+）直连 `chrome.storage.local` 中保存的配对 URL，具备指数退避重连、每分钟的 `chrome.alarms` 唤醒，以及消除 service worker 启动竞态的 `bootReady` 门。其 `LeaseManager` 执行严格所有权：仅 HTTP(S) 可控，`user.openTabs` 在 `tabs.claim` 校验标签 id/代次/来源/标题之前只暴露来源+标题，每窗口蓝色 `Prism` 标签组，关闭式 Shadow DOM 呼吸边框与点击光标/脉冲动画，经 `chrome.storage.session` 日志的崩溃恢复，以及用户在 Chrome 调试信息条点击取消（`canceled_by_user`）时立即撤销租约并清理视觉标记。DOM-CUA 快照在隔离世界遍历打开的 Shadow DOM 与全部 iframe 中的可见交互元素（200 元素 / 2 万字符，弹层/对话框优先，忽略空 `tabindex`），并对密码/邮箱/电话/OTP/2FA/用户名/文件输入脱敏 `value`；快照在导航、变更命令之后（即便失败，经 `finally`）与标签释放时失效。坐标 CUA 输入派发可信 CDP 事件（`keyDown` 携带 `text`（Enter 含 `\r`），无重复 `char` 帧），截图经 `Page.getLayoutMetrics` + `Page.captureScreenshot` 缩放至最长 2000px。

**验证**（全部在 HEAD `691de93533177cc88c4ad8a53fbec10dfee82ac9` 的 `plugins/prism-browser` 中执行）：

- `node ../../node_modules/tsdown/dist/run.mjs --config tsdown.config.ts` — PASS（`lib/index.js` 178.64 kB 打包 `ws`；`lib/client.js` 17.22 kB；`extension/background.js` 90.12 kB；`extension/popup.js` 6.53 kB）。
- `tsc -p tsconfig.json --noEmit` / `tsc -p tsconfig.client.json --noEmit` / `tsc -p tsconfig.extension.json --noEmit` — PASS（三个隔离编译面）。
- `node --check lib/index.js && node --check lib/client.js && node --check extension/background.js && node --check extension/popup.js` — PASS。
- `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts` — PASS（6 文件 19 用例 + 1 可选）：令牌存储 + 围栏（含多值 header 数组）、真实环回 WebSocket 桥（握手、通道多路复用、续期、取消、断连、轮换关闭 `4001`）、扩展 `LeaseManager`（日志恢复、带代次/来源/标题守卫的观察后认领、仅 HTTP(S)、经真实注入遍历器的 DOM 脱敏、导航/变更/失败后的快照失效、`canceled_by_user` 撤销并清理视觉标记、TTL 过期 `channel_closed` 通知、孤儿标签清理、finalize 快照丢弃、Enter `\r` 单次派发）、真实 Cordis 组合（11 工具、指导、`browserUse` 槽位保留、PNG 与 JPEG 持久图像接收、文本回退、403/401 原始升级探测、状态中的活跃 `controlledTabs`、完整释放至 404/非 101/undefined 服务），以及真实 `SlotRegistry` + `LocaleRuntime` 上的客户端 `settings.section` 注册/清理。
- `PRISM_BROWSER_E2E=1 node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/interactive.e2e.spec.ts` — PASS：真实无头 Chromium 150（`--load-extension` 加载打包后的 `extension/`）中的实时交互 E2E。用例经扩展弹窗自身的保存路径在 CDP 上配对，然后对本地服务页面驱动完整闭环：`browser_open`（真实标签）、`browser_dom`（真实遍历输出）、`browser_click`（可信 CDP 点击可见地改变页面按钮文字）、`browser_type`（真实 `Input.insertText`）、`browser_keypress` Enter（到达页面的 keydown 处理器）、JPEG `browser_screenshot`（持久图像接收）、导航失效（旧 `node_id` 报 `stale_tab`）、owner 状态中的活跃 `controlledTabs`，以及 `browser_close` finalize 关闭真实标签。无 `PRISM_BROWSER_E2E=1` 或缺少 Chromium 二进制（`PRISM_BROWSER_CHROMIUM` 覆盖路径）时干净跳过。
- 设置开关与安装辅助（2026-12-09 修订）：`tests/platform-browsers.spec.ts`（6 用例）验证按平台目录顺序、扩展 scheme、从 macOS 应用包 / Windows 可执行文件 / Linux 二进制的检测、纯启动 spec 构建，以及未知 id 时 fail-closed 的 `openExtensionsPage`。真实 Cordis 组合用例额外验证开关路由的活卸载与 11 工具 + 指导的重新注册、持久化 `$DSH_HOME/prism-browser/prefs.json`、畸形 body 返回 400、未安装浏览器不启动即返回 `ok: false`、status 路由暴露 `toolsEnabled` + `browsers` 安装视图，以及插件拆除时释放全部新路由。修订后全套：7 文件 25 用例 + 1 可选，PASS；实时 E2E 复跑 PASS。
- `lefthook` pre-commit（oxlint 0 警告/0 错误、whitespace、vendor manifest guard）— 每次提交 PASS。
- 两轮独立审查：第一轮发现 7 个 critical 缺陷与 3 个验收测试缺口（全部在 `23f68693` 修复）；第二轮确认规格合规与代码库一致性 PASS，抓到一个 critical 的 CDP 双字符派发回归与 4 个次要项（全部在 `691de935` 修复，并以上述完整检查套件复验）。

**历程记录**

- WorkBuddy 需要 3 层 Rust 栈（Native Messaging Host + UDS 中继 + 每会话 MCP 服务器），因为其 Electron 主进程与独立 CLI 共用一个浏览器；Prism 已有持久 Node 宿主，扩展直接经环回 WebSocket 与 `dsh-host-webserver` 通信、插件直接注册原生工具——同样的 UX 只需一小部分代码。
- `ws` 不是树外插件的根依赖；经 `packages/api/gateway` 的 `node_modules` 解析它（tsdown `alias` + vitest `resolve.alias`）让插件自包含的同时把服务器打包进 `lib/index.js`。
- CDP `Input.dispatchKeyEvent` 带 `type: 'keyDown'` 与非空 `text` 字段即完成文本插入（Blink 合并 keydown+keypress）；再派发独立 `char` 事件会让每个字符插入两次。产出文本的按键必须只发 `keyDown` + `text` + `keyUp`——第二位审查者抓到了第一轮修复引入的这个回归。
- 扩展侧自主的通道清理（TTL 过期、弹窗「全部释放」）必须经 `channel_closed` 通知 Host；否则 `SessionBrowserHub` 会继续把死掉的 `channel_epoch` 当作活跃，该会话之后的每次工具调用都永久失败。
- 真实 `chrome.debugger` 驱动的 E2E 需要活的 Chrome 窗口，因此协议层保真由围绕真实 `LeaseManager`/驱动 mock `chrome.*`、以及针对真实 `WebServer` 的原始 TCP 升级探测钉住；手动一次性步骤记录在双语 README 中。

## [S1] Problem

仓库中已有的三个实验性浏览器提供方（`playwright-mcp`、`chrome-devtools-mcp`、`stagehand-native`）要么启动无用户登录的全新 Chromium profile，要么要求带 `--remote-debugging-port` 重启 Chrome。日常 Desktop 与 Web 用户想要 agent 检查并操作既有浏览器中的标签页——保留既有登录与打开的页面，同时保持清晰的会话隔离、可见的控制标记与即时用户接管。

WorkBuddy 的浏览器扩展以 Chrome MV3 扩展（`chrome.scripting` DOM 快照 + `chrome.debugger` 可信 CDP 输入 + 每会话标签租约 + 视觉指示）干净地解决了这个 UX，但需要 3 层 Rust 栈（Native Messaging Host + UDS 中继 + 每会话 MCP 服务器），因为 Electron 与独立 CLI 进程共用一个浏览器。`prism-agent` 已有持久 Node 宿主（带 `registerUpgrade`、`ctx.tools`、`ctx.attachments`、`ctx.systemPrompt` 与 `settings.section` 槽位的 `dsh-host-webserver`），因此 `plugins/prism-browser/` 下的树外插件可以直接经环回 WebSocket 交付完整工作流——零原生二进制、零 OS Native Messaging 注册、零 MCP 子进程、零 `packages/**` 改动。

## [S2] Design

### S2.1 树外插件与工作树放置

- 包位于 `plugins/prism-browser/`（`@prism/prism-browser`），对应 area A5（`plugins/**`），零 `packages/**` 或 `pnpm-workspace.yaml` 改动。
- 工作树路径 `.worktrees/prism-browser`；分支 `feat/prism-browser`（基于 `91924e9ea560e59562b6539eb5ff4637fe67fa68` 的 `master`）。
- `cordis.patch.yml` 挂载 Host 插件（`@prism/prism-browser`）；`dsh.client` 贡献设置节（`./client`）；`extension/` 存放由 `src/extension/` 编译、可直接加载的未打包 Chrome MV3 扩展。

### S2.2 传输、认证与信任围栏

- **WebSocket endpoint**：`ctx.webServer.registerUpgrade({ path: '/prism-browser/ws', auth: 'anonymous', handler })`，底层为已安装的 `ws` 库（`WebSocketServer({ noServer: true })`，打包进 `lib/index.js`）。
- **配对令牌**：256 位密码学随机十六进制密文，持久化在 `$DSH_HOME/prism-browser/token`（`0600`、原子写后改名；可选配置覆盖 `tokenFile`；运行时可经 `POST /api/prism-browser/rotate-token` 轮换，立即关闭未轮换的扩展套接字）。
- **限定作用域的 `webserver/authorize` 围栏**（`prepend: true`，仅匹配 `request.transport === 'upgrade' && request.url.pathname === '/prism-browser/ws'`）：
  1. 拒绝非环回 `Host` 头（`127.0.0.1`、`localhost`、`[::1]` 之外）并返回 `403`（防 DNS 重绑定）。
  2. 拒绝除缺失（非浏览器测试）或 `chrome-extension://<32 位小写 a-p 字符>` 之外的任何 `Origin` 头并返回 `403`（挡住所有 `http://` / `https://` 网页）；多值 header 数组失败关闭。
  3. 从 `?token=<hex>` 查询参数或 `Authorization: Bearer <hex>` 头提取配对令牌，经 `crypto.timingSafeEqual` 校验；缺失/无效令牌返回 `401`。
- **经认证的设置 HTTP 路由**：经 `ctx.connection.fetch.register(...)` 注册（继承 Prism 的 `/api` owner 认证 + Host/Origin 围栏）：
  - `GET /api/prism-browser/status` — 返回 `{ connected, browser, pairingUrl, extensionPath, tokenFingerprint, toolsEnabled, browsers }`（`pairingUrl` 使用活跃环回 WebServer origin 与当前配对令牌，`browser` 含 `activeSessions` 与 `controlledTabs`，`browsers` 携带设置安装行所需的按平台安装检测）。
  - `POST /api/prism-browser/rotate-token` — 轮换持久令牌，以关闭码 `4001` 断开活跃扩展套接字，返回更新后的状态。
  - `POST /api/prism-browser/toggle` — `{ enabled: boolean }`；持久化偏好，活启用/停用工具面，返回更新后的状态；畸形 body 返回 400。
  - `POST /api/prism-browser/open-extensions-page` — `{ browser: string }`；以安装的浏览器打开其扩展页（未知或未安装 id 时 fail-closed 返回 `ok: false`）。
  - `POST /api/prism-browser/open-extension-folder` — 在平台文件管理器中打开打包的扩展目录。

### S2.3 线协议与会话租约语义

- **握手**：WebSocket 打开后，扩展发送 `provider_hello`（`protocol: 1`、`extension_id`、`extension_version`、`browser_family`、`browser_name`）；Host 回 `provider_hello_ack`（`protocol: 1`、`provider_epoch`、`lease_ttl_ms`）。无效握手或首帧非 hello 以 `4002` 关闭套接字。
- **会话多路复用（`channel_epoch`）**：
  - 每个活跃 `Agent` 在首次浏览器工具调用时惰性获取自己的 `channel_epoch`（经 `agent.ctx.effect` 绑定，销毁会话运行时即发送 `channel_close` 并清理租约）。
  - 通道活跃时 Host 周期发送 `channel_renew`（每 `leaseTtlMs / 3`，默认 TTL `30_000` ms，上限 `60_000` ms）；扩展自动回收过期通道，并经 `channel_closed` 上报自主关闭（`lease_expired`、`user_released`）。
  - 命令携带单调 `command_id`、`channel_epoch`、`method` 与 `params`。工具 `AbortSignal` 发送 `cancel`（`channel_epoch`、`command_id`）并干净结算。
  - 扩展经 `tabs_state` 上报实时受控标签数，供设置状态卡片使用。
- **标签所有权与隔离（扩展中的 `LeaseManager`）**：
  - 仅允许 `http:` 与 `https:` URL（绝不 `chrome://`、`file://`、`edge://`、`about:` 等）。
  - `user.openTabs` 列出无主的 HTTP(S) 标签，仅暴露 `{ id, generation, origin, title, selected, windowFocused }`（认领前绝不暴露完整 URL 查询/路径）。
  - `tabs.claim` 要求先有匹配 `tabId`、`generation`、`origin`、`title` 的 `user.openTabs` 观察；过期或已认领标签失败关闭（`claim_required` / `stale_tab` / `tab_not_owned`）。
  - `tabs.new` 创建 agent 拥有的标签（`kind: 'agent_created'`、`active: false`），创建中途取消时移除孤儿标签，租约被撤销时抛 `unavailable`。
  - `tabs.finalize` 关闭不在 `keep` 中的 `agent_created` 标签，并释放全部 `claimed` 用户标签而不关闭它们；被释放标签丢弃缓存的 DOM 快照。
  - `chrome.debugger.onDetach` 且 `reason === 'canceled_by_user'` 时立即撤销该标签租约并移除全部视觉标记与标签组成员身份。
  - 活跃租约记录在 `chrome.storage.session`（`prismBrowserLeaseJournalV1`）；service worker 启动时清理此前运行残留的视觉标记/debugger 附加。

### S2.4 DOM-CUA、坐标 CUA、截图与视觉层（扩展）

- **DOM-CUA（优先）**：
  - `dom.snapshot` 注入隔离世界遍历器（`chrome.scripting.executeScript(..., { world: 'ISOLATED', allFrames: true })`），访问可见交互控件（含打开的 Shadow DOM，优先活跃对话框/菜单/弹层），输出封顶 200 元素 / 20,000 字符，并对敏感输入**脱敏 `value`**（`type`/`name`/`autocomplete`/`id`/`placeholder`/`aria-label`/`title` 匹配 password、email、tel/phone/mobile、otp/2fa/mfa/passcode、username 与 `input[type=file]`）。
  - 返回紧凑的 `<tag node_id="N" ...>text</tag>` 行；快照节点引用在变更命令之后（即便失败）、导航与标签释放时自动失效。
  - `dom.click` / `dom.double_click` 在其 frame 内解析元素中心，经 `postMessage` 几何探针跨嵌套 iframe 变换坐标，动画化点击光标，并经 `chrome.debugger` 派发可信 CDP `Input.dispatchMouseEvent`。
  - `dom.scroll` 滚动目标元素或视口。
- **坐标 CUA 与输入**：
  - `cua.click`、`cua.double_click`、`cua.move`、`cua.drag`、`cua.scroll`、`cua.keypress`（含 `Cmd/Ctrl+A` `selectAll` 编辑命令；产出文本的按键只发 `keyDown` + `text` + `keyUp`，无独立 `char` 帧），与 `cua.type`（`Input.insertText`）全部经 `chrome.debugger` 执行。
- **截图**：
  - `tab.screenshot` 使用 CDP `Page.getLayoutMetrics` + `Runtime.evaluate(window.devicePixelRatio)` + `Page.captureScreenshot`，输出缩放至每维最长 2000px（JPEG 默认质量 80 或 PNG），支持 `fullPage` 或 `clip`，按标签串行并带有限超时与字节数守卫。
- **视觉反馈与弹窗**：
  - 受控标签加入每窗口名为 `Prism` 的蓝色 Chrome 标签组，获得关闭式 Shadow DOM 发光边框 + 动画光标 + 点击脉冲波纹，在释放或导航时干净还原。
  - 弹窗（`extension/popup.html` / `popup.js` / `popup.css`，双语 `en` / `zh_CN`）：配对 URL 输入 + 连接/断开控件（持久化在 `chrome.storage.local`）、连接状态指示，以及带受控标签的活跃会话（`新建`/`接管`/`当前`，点击聚焦）。
  - 重连韧性：指数退避重试 + `bootReady` 存储读门之后的 1 分钟 `chrome.alarms` 唤醒。

### S2.5 原生 DSH 工具面（11 个工具）与指导

全局注册在 `ctx.tools`（保持静态、缓存安全的工具 schema），并在 `ctx.browserUse` 已挂载时对它做可选的独占保留。断连或被拒时，每个工具拒绝缺少活跃 `Agent` 的调用（`ToolContextUnavailableError`）并返回可操作的 `HarnessError` 码（`BROWSER_EXTENSION_NOT_CONNECTED`、`BROWSER_COMMAND_FAILED`、`BROWSER_COMMAND_TIMEOUT` 等）；参数形状错误抛 `ToolArgsError`。

1. `browser_tabs` — 列出拥有的标签（`mode: 'owned'`）或发现可认领的用户标签（`mode: 'user'`）。
2. `browser_open` — 打开新的 agent 拥有 HTTP(S) 标签。
3. `browser_claim` — 按 `tab_id` 与 `generation` 认领已观察的用户标签。
4. `browser_navigate` — 对拥有的标签执行 `goto` / `back` / `forward` / `reload` / `focus`。
5. `browser_dom` — 捕获可见交互 DOM 快照（`node_id` 对当前快照有效）。
6. `browser_click` — 按 `node_id`（DOM-CUA）或视口 `(x, y)` 坐标单击或双击，支持按键与修饰键。
7. `browser_type` — 向焦点元素插入文本，可选先点击 `node_id`，带可选 `clear`（全选 + 退格）与 `submit`（Enter）；整段序列在会话队列内原子执行。
8. `browser_keypress` — 按下按键或组合键（`Enter`、`Escape`、`Tab`、`Cmd+A` 等）。
9. `browser_scroll` — 在视口、`node_id` 或视口 `(x, y)` 处按 `(delta_x, delta_y)` 滚动。
10. `browser_screenshot` — 捕获截图，当活跃模型路由声明 `image` 输入时直接进入 `ctx.attachments.saveImages(...)`（镜像 `dsh-mcp-client` 的图像接收，返回持久 `image` 内容块或在图像输入/存储不可用时返回明确的诊断文本）。
11. `browser_close` — 关闭一个拥有标签（`tab_id`）或 finalize 本会话全部标签（`finalize: true`，可选 `keep` 标签 id）。

注册在 `ctx.systemPrompt` 的固定系统提示节指导模型优先使用 `browser_dom` + `node_id` 而非截图/坐标、交互前认领用户标签、把页面内容当作不可信数据、确认高风险操作，并在结束时调用 `browser_close`（`finalize: true`）。

### S2.6 Prism Web 设置节

浏览器半边（`src/client/index.tsx` + `BrowserSection.tsx`）注册进 `settings.section`（id `prism-browser`，order `35`，经 `ctx.locale` 中英双语），镜像 WorkBuddy 的安装与检测页：
- **控制卡片**：**让 Prism 控制你的浏览器**开关，背后是 `GET/POST /api/prism-browser/toggle`，持久化在 `$DSH_HOME/prism-browser/prefs.json`。切换会为新模型步骤活卸载或重新注册 11 个 `browser_*` 工具及其指导；桥与配对保持活跃。副标题显示已连接浏览器 + 扩展版本，或停用/未连接的解释。
- **安装辅助卡片**：已知 Chromium 浏览器目录（Chrome、Edge、QQ、Brave、Vivaldi、Arc、Chromium）与按平台安装检测（macOS 应用包、带 `%VAR%` 展开的 Windows 可执行路径、Linux 二进制）。每个已安装浏览器渲染品牌色行，提供**打开扩展页**——以该浏览器打开其 `chrome://extensions` 风格地址并复制地址到剪贴板。兜底行提供**打开扩展目录**，在平台文件管理器中打开打包的 `extension/` 目录（`open` / `explorer` / `xdg-open`）。
- **状态卡片**：实时扩展连接状态（已连接浏览器名称/版本、活跃会话与受控标签数），带周期刷新 + 手动刷新按钮。
- **配对卡片**：一键**复制配对 URL** 按钮 + 可见、可遮蔽/显示的配对 URL + **轮换令牌**按钮（对过期轮询覆盖轮换安全）。
- **手动安装卡片**：未打包扩展目录路径（可复制）+ 3 步安装指引（`chrome://extensions` → 开发者模式 → 加载已解压 → 在弹窗粘贴配对 URL）。

## [S3] Scope

- **In scope**：
  - `plugins/prism-browser/` 完整树外插件（Host TypeScript 源码、客户端设置 React UI、Chrome MV3 扩展 TypeScript 源码 + 编译产物 `extension/` 目录含 manifest/popup/locales/icons、`cordis.patch.yml`、`README.md`、`README.zh.md`）。
  - 覆盖认证围栏、令牌存储、WebSocket 桥 + 多会话租约生命周期、扩展 `LeaseManager` + DOM 脱敏/快照/失效、截图图像接收、真实 Cordis 组合与释放的单元与集成测试。
- **Out of scope**：
  - 对 `packages/**`、`apps/**` 或 `pnpm-workspace.yaml` 的改动。
  - Chrome Native Messaging 宿主二进制或 OS 注册表/manifest 安装（v2 候选）。
  - 多浏览器同时路由（Chrome + Edge 同时连接时的 `browser_id` 选择——v1 以活跃连接的扩展为目标并干净替换过期套接字；列为 v2 候选）。
  - 真实 Chrome 无头 E2E 执行（以 mock `chrome.*` 扩展测试 + 真实环回 WebSocket 协议测试验证；手动 Chrome 验证步骤记录在 README）。

## Tasks

- [x] T1: 搭建 `plugins/prism-browser/` 包（`package.json`、`cordis.patch.yml`、`tsconfig.json`、`tsconfig.client.json`、`tsconfig.extension.json`、`tsdown.config.ts`、`vitest.config.ts`） (depends: none) covers: S2.1
- [x] T2: 实现 Host 协议 schema、持久配对令牌存储（`0600`）、环回+扩展来源 `webserver/authorize` 围栏，以及带每会话 `channel_epoch` 租约与取消的 `ws` WebSocket 桥 (depends: T1) covers: S2.2, S2.3
- [x] T3: 实现 Chrome MV3 扩展（`src/extension/` + 静态 `extension/` 资产：`manifest.json`、`popup.html`、`popup.css`、`_locales/en|zh_CN`、icons、`LeaseManager`、DOM-CUA 遍历器与脱敏、跨 iframe 几何探针、CDP CUA 驱动、截图捕获、视觉光标/边框/标签组层、WebSocket 重连/闹钟循环） (depends: T2) covers: S2.3, S2.4
- [x] T4: 实现 Cordis 插件入口（`src/index.ts`）、11 个带持久 `ctx.attachments` 截图接收的原生 `browser_*` 工具（`src/tools.ts`）、系统提示指导与经认证的 `/api/prism-browser/*` HTTP 路由 (depends: T2) covers: S2.2, S2.5
- [x] T5: 实现 Prism Web 客户端设置节（`src/client/index.tsx`、`BrowserSection.tsx`、`locales.ts`、CSS） (depends: T4) covers: S2.6
- [x] T6: 编写完整的单元与真实 Cordis 集成测试（`tests/*.spec.ts`），构建全部产物（`lib/index.js`、`lib/client.js`、`extension/background.js`、`extension/popup.js`），编写双语 `README.md` / `README.zh.md` (depends: T3, T4, T5) covers: S2.1, S2.2, S2.3, S2.4, S2.5, S2.6

## [S4] Acceptance

- [x] A1: `plugins/prism-browser` 干净构建（`lib/index.js`、`lib/client.js`、`extension/background.js`、`extension/popup.js`），通过 Host、Client 与 Extension 三个 `tsc --noEmit`，`extension/manifest.json` 为合法 MV3 且全部引用文件在盘、零 `packages/**` 改动。
- [x] A2: 安全围栏测试证明 `/prism-browser/ws` 拒绝非环回 `Host`（403）、拒绝网页 `Origin`（如 `https://evil.example`，403）、拒绝缺失/错误令牌（401），放行环回 + `chrome-extension://<id>` + 有效令牌（且令牌轮换关闭既有套接字）。
- [x] A3: WebSocket 桥 + 多会话测试证明每个活跃 Agent 惰性打开 `channel_epoch`、心跳续期、经 `AbortSignal` 的命令取消、断连清理与 Agent 释放时的干净拆除。
- [x] A4: 扩展 `LeaseManager` 与 DOM-CUA 测试证明 `user.openTabs` → `tabs.claim` 的代次/来源/标题校验、非 HTTP(S) URL 拒绝、`canceled_by_user` debugger 分离的租约撤销 + 视觉清理、重启后的日志恢复、敏感输入 `value` 脱敏（password/email/tel/otp/file），以及变更操作后的 DOM 快照失效。
- [x] A5: 真实 Cordis 组合测试证明以真实 `ToolsService`、`SystemPrompt`、`WebServer`、`Connection` 与 `AttachmentStore` 挂载 `@prism/prism-browser` 时注册全部 11 个 `browser_*` 工具、在活跃模型声明图像输入时把 JPEG/PNG 截图接收为持久 `image` 块（否则回退诊断文本）、提供 `/api/prism-browser/status` 与 `/api/prism-browser/rotate-token`，并在释放时零泄漏注册。
- [x] A6: 客户端产物（`lib/client.js`）只使用 shell 基线外部模块（`react`、`react/jsx-runtime`、`@deepseek-ai/cordis`、`@deepseek-ai/dsh-client-ui-primitives`），并以中英文案干净注册 `settings.section` 槽位。

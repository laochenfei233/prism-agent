# @prism/prism-browser

[English](README.md) | 中文

通过本机回环 WebSocket 桥接从 Prism Agent 操控你日常使用的 Chrome、Edge 或 Arc 浏览器——在保留已有登录态的同时，按 Agent 会话隔离受控标签页。

## 架构概览

- **出树 Cordis 插件（`plugins/prism-browser/`）**：在现有 `dsh-host-webserver` 上挂载回环 WebSocket 桥接路由（`/prism-browser/ws`），持久化 256-bit 配对令牌（`$DSH_HOME/prism-browser/token`，权限 `0600`），直接在 `ctx.tools` 注册 11 个原生 `browser_*` 工具，截图经 `ctx.attachments` 持久化准入，在 `ctx.systemPrompt` 注入操作指引，并在设置页注册「浏览器扩展」卡片（`settings.section`，id 为 `prism-browser`）。
- **设置页**对标 WorkBuddy 的安装引导体验：**「让 Prism 控制浏览器」开关**（持久化在 `$DSH_HOME/prism-browser/prefs.json`；实时启停 11 个工具与指引，对新的模型步骤生效）、自动检测已安装的 Chromium 系浏览器（Chrome、Edge、QQ、Brave、Vivaldi、Arc、Chromium）并提供一键**「打开扩展页」**（拉起对应浏览器并复制 `chrome://extensions` 式地址）、兜底**「打开扩展文件夹」**、可遮罩/显示的配对地址与令牌轮换，以及手动安装步骤。
- **Chrome MV3 扩展（`extension/`）**：使用保存在 `chrome.storage.local` 的配对地址直连本地 Prism Host WebSocket。无需 Rust 二进制、无需写入操作系统 Native Messaging 清单或注册表、无需拉起 MCP 子进程。
- **会话隔离与安全边界**：
  - `/prism-browser/ws` 升级握手强制校验回环 `Host`、空或 `chrome-extension://<32位小写a-p>` 的 `Origin`、以及常量时间比较的配对令牌（非法 Host/Origin 返回 `403`，令牌错误返回 `401`）。
  - 仅允许控制 `http://` 和 `https://` 页面；`browser_tabs(mode: "user")` 在认领前仅暴露 `origin` 与标题，认领（`browser_claim`）校验 `tab_id`、`generation`、`origin` 和 `title`。
  - 受控标签页自动归入蓝色 `Prism` 标签组并渲染 closed Shadow DOM 呼吸边框与点击波纹；点击 Chrome 顶部调试黄条的「取消」（`canceled_by_user`）会立即撤销该标签页租约并清理全部视觉标记。
  - `browser_dom` 自动脱敏密码、邮箱、电话、OTP/2FA、用户名及文件输入框的 `value`，并在导航或交互操作后自动令旧 `node_id` 失效。

## 原生工具一览（11 个）

| 工具 | 用途 |
|---|---|
| `browser_tabs` | 列出当前会话受控标签页（`mode: "owned"`）或可认领的用户标签页（`mode: "user"`，仅返回 origin 与标题） |
| `browser_open` | 新建一个由当前会话控制的 HTTP(S) 标签页 |
| `browser_claim` | 按 `tab_id` 与 `generation` 显式认领用户已打开的标签页 |
| `browser_navigate` | 对受控标签页执行 `goto`、`back`、`forward`、`reload` 或 `focus` |
| `browser_dom` | 采集可见交互 DOM 快照（覆盖 open Shadow DOM 与全 iframe，敏感字段自动脱敏） |
| `browser_click` | 按 `node_id`（跨 iframe 可信 CDP 点击）或视口坐标 `(x, y)` 单击/双击 |
| `browser_type` | 通过 CDP `Input.insertText` 输入文本（可选先点 `node_id`、`clear`、`submit`） |
| `browser_keypress` | 发送按键或组合键（`Enter`、`Escape`、`Tab`、`Cmd+A` 等） |
| `browser_scroll` | 滚动视口、指定 `node_id` 或在 `(x, y)` 处滚轮滚动 |
| `browser_screenshot` | 截取最大边 2000px 缩放的 JPEG/PNG 截图；当前模型支持图像输入时通过 `ctx.attachments` 持久化准入 |
| `browser_close` | 关闭单个受控标签页，或通过 `finalize: true` 批量收尾（关闭新建标签页、无损释放认领标签页） |

## 构建与安装

1. 构建插件与扩展产物：

```sh
pnpm --dir plugins/prism-browser run build
```

2. 在 Prism Profile 中挂载该插件（或在启动 `dsh web` 时传入 `--patch plugins/prism-browser/cordis.patch.yml`）。
3. 打开 `chrome://extensions`（或 `edge://extensions`），开启「开发者模式」，点击「加载已解压的扩展程序」，选择 `plugins/prism-browser/extension/` 目录。
4. 在 Prism Web / Desktop 打开「设置 → 浏览器扩展」，复制「配对地址」，粘贴到浏览器工具栏的 Prism Browser 弹窗中并点击「保存并连接」。

## 验证命令

```sh
pnpm --dir plugins/prism-browser run build
pnpm --dir plugins/prism-browser run typecheck
pnpm --dir plugins/prism-browser run test
```

## 已知限制

- 每个 Prism Host 实例同一时间维护一条活跃扩展连接（新认证连接会替换旧连接；多浏览器并发路由留作后续扩展）。
- 当桌面端重启后切换端口或主动轮换令牌时，需从设置页重新复制配对地址粘贴到扩展弹窗。
- 自动化测试已覆盖鉴权围栏、WebSocket 桥接、扩展租约管理、DOM 脱敏与真实 Cordis 组合；真实 Chrome 浏览器交互请按上方步骤手动实测。

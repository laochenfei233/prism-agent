/**
 * Locale dictionaries for the Prism Browser Web Settings section.
 * English copy uses sentence case per DSH prose conventions.
 * @module @prism/prism-browser/client/locales
 */

/** Locale namespace owned by `@prism/prism-browser`. */
export const NS = 'prismBrowser.settings'

/** Every dictionary key defined by the settings section. */
export type BrowserLocaleKey =
  | 'nav'
  | 'title'
  | 'beta'
  | 'subtitle'
  | 'control.title'
  | 'control.subtitle.off'
  | 'control.subtitle.on'
  | 'control.subtitle.onDisconnected'
  | 'install.assist.title'
  | 'install.row.hint'
  | 'install.openPage'
  | 'install.openPage.copied'
  | 'fallback.title'
  | 'fallback.hint'
  | 'fallback.openFolder'
  | 'status.connected'
  | 'status.disconnected'
  | 'status.loading'
  | 'status.browserMeta'
  | 'status.sessions'
  | 'status.controlledTabs'
  | 'status.refresh'
  | 'pairing.title'
  | 'pairing.discovery.status'
  | 'pairing.codeHint'
  | 'pairing.code.generate'
  | 'pairing.code.regenerate'
  | 'pairing.code.none'
  | 'pairing.code.meta'
  | 'pairing.code.hint'
  | 'pairing.advanced'
  | 'pairing.unavailable'
  | 'pairing.copy'
  | 'pairing.copied'
  | 'pairing.show'
  | 'pairing.hide'
  | 'pairing.rotate'
  | 'pairing.rotating'
  | 'pairing.rotated'
  | 'pairing.fingerprint'
  | 'install.title'
  | 'install.pathLabel'
  | 'install.copyPath'
  | 'install.step1'
  | 'install.step2'
  | 'install.step3'
  | 'toggle.offNotice'
  | 'toggle.onNotice'
  | 'error.load'
  | 'error.rotate'
  | 'error.action'

export const en: Record<BrowserLocaleKey, string> = {
  nav: 'Browser extension',
  title: 'Browser extension',
  beta: 'Beta',
  subtitle: 'Connect your Chrome or Edge browser over local loopback WebSocket so Prism can operate tabs with your existing logins.',
  'control.title': 'Let Prism control your browser',
  'control.subtitle.off': 'Enable to let agent sessions operate browser tabs.',
  'control.subtitle.on': 'Enabled · new model steps can call the browser tools.',
  'control.subtitle.onDisconnected': 'Enabled, but the extension is not connected yet.',
  'install.assist.title': 'Install in your browser',
  'install.row.hint': 'Opens the extensions page and copies the extension folder path — paste it in the load-unpacked dialog (Cmd+Shift+G).',
  'install.openPage': 'Open extensions page',
  'install.openPage.copied': 'Opened page & copied folder path',
  'fallback.title': 'Extensions page unavailable?',
  'fallback.hint': 'Reveals the packaged extension folder in Finder (parent dir, pre-selected) for the load-unpacked dialog. Works in any Chromium-based browser.',
  'fallback.openFolder': 'Reveal extension folder',
  'status.connected': 'Extension connected',
  'status.disconnected': 'Extension not connected',
  'status.loading': 'Checking extension status…',
  'status.browserMeta': '{browser} · Extension v{version}',
  'status.sessions': 'Active sessions: {count}',
  'status.controlledTabs': 'Controlled tabs: {count}',
  'status.refresh': 'Refresh',
  'pairing.title': 'Pairing',
  'pairing.discovery.status': 'Auto-pairing window open — the extension pairs itself when you open its popup ({minutes} min left).',
  'pairing.codeHint': 'Generate a pairing code, then type it in the Prism Browser extension popup to connect automatically.',
  'pairing.code.generate': 'Generate pairing code',
  'pairing.code.regenerate': 'Regenerate pairing code',
  'pairing.code.none': 'No active pairing code.',
  'pairing.code.meta': 'Valid for about {minutes} min · {uses} connection(s) left.',
  'pairing.code.hint': 'The code only works on this machine and expires quickly; the extension stores the connection automatically afterwards.',
  'pairing.advanced': 'Advanced: full pairing URL',
  'pairing.unavailable': 'Web server origin is not available yet.',
  'pairing.copy': 'Copy pairing URL',
  'pairing.copied': 'Copied',
  'pairing.show': 'Reveal',
  'pairing.hide': 'Hide',
  'pairing.rotate': 'Rotate token',
  'pairing.rotating': 'Rotating…',
  'pairing.rotated': 'Token rotated. Active extension connections were disconnected; paste the new URL in the extension popup.',
  'pairing.fingerprint': 'Token fingerprint: {fingerprint}',
  'install.title': 'Manual install',
  'install.pathLabel': 'Extension folder',
  'install.copyPath': 'Copy path',
  'install.step1': 'Open chrome://extensions (or edge://extensions) and enable Developer mode.',
  'install.step2': 'Click "Load unpacked" and select the extension folder shown above.',
  'install.step3': 'Open the Prism Browser toolbar popup, paste the pairing URL, and click Save & connect.',
  'toggle.offNotice': 'Browser tools disabled. New model steps cannot call them until re-enabled.',
  'toggle.onNotice': 'Browser tools enabled.',
  'error.load': 'Failed to load browser extension status: {detail}',
  'error.rotate': 'Failed to rotate pairing token: {detail}',
  'error.action': 'Action failed: {detail}',
}

export const zh: Record<BrowserLocaleKey, string> = {
  nav: '浏览器扩展',
  title: '浏览器扩展',
  beta: 'Beta',
  subtitle: '通过本机回环 WebSocket 连接 Chrome / Edge 扩展，让 Prism 在保留现有登录态的前提下安全操作受控标签页。',
  'control.title': '让 Prism 控制浏览器',
  'control.subtitle.off': '开启后，Agent 会话才能操作浏览器标签页。',
  'control.subtitle.on': '已启用 · 新的模型步骤可以调用浏览器工具。',
  'control.subtitle.onDisconnected': '已启用，但扩展尚未连接。',
  'install.assist.title': '在浏览器中安装',
  'install.row.hint': '打开该浏览器的扩展页，并复制扩展目录路径——在加载对话框中按 ⌘+Shift+G 粘贴即可。',
  'install.openPage': '打开扩展页',
  'install.openPage.copied': '已打开页面并复制路径',
  'fallback.title': '打不开扩展页？',
  'fallback.hint': '在访达中显示扩展目录（定位到上一级并选中），用开发者模式手动加载，适用于任意 Chromium 内核浏览器。',
  'fallback.openFolder': '在访达中显示',
  'status.connected': '扩展已连接',
  'status.disconnected': '扩展未连接',
  'status.loading': '正在检查扩展状态…',
  'status.browserMeta': '{browser} · 扩展 v{version}',
  'status.sessions': '活跃会话：{count}',
  'status.controlledTabs': '受控标签页：{count}',
  'status.refresh': '刷新',
  'pairing.title': '配对',
  'pairing.discovery.status': '自动配对窗口已开启——现在打开扩展弹窗即可自动完成连接（剩 {minutes} 分钟）。',
  'pairing.codeHint': '生成配对码，在 Prism Browser 扩展弹窗中输入即可自动完成连接。',
  'pairing.code.generate': '生成配对码',
  'pairing.code.regenerate': '重新生成配对码',
  'pairing.code.none': '当前没有有效的配对码。',
  'pairing.code.meta': '约 {minutes} 分钟内有效 · 剩余 {uses} 次连接。',
  'pairing.code.hint': '配对码只在本机有效且很快过期；连接成功后扩展会自动保存连接，无需再输入。',
  'pairing.advanced': '高级：完整配对地址',
  'pairing.unavailable': '本地 Web 服务端口尚未就绪。',
  'pairing.copy': '复制配对地址',
  'pairing.copied': '已复制',
  'pairing.show': '显示',
  'pairing.hide': '隐藏',
  'pairing.rotate': '轮换令牌',
  'pairing.rotating': '轮换中…',
  'pairing.rotated': '令牌已轮换，已断开原有扩展连接；请在扩展弹窗中重新粘贴新的配对地址。',
  'pairing.fingerprint': '令牌指纹：{fingerprint}',
  'install.title': '手动安装',
  'install.pathLabel': '扩展目录',
  'install.copyPath': '复制路径',
  'install.step1': '在浏览器打开 chrome://extensions（或 edge://extensions）并开启「开发者模式」。',
  'install.step2': '点击「加载已解压的扩展程序」，选择上方显示的扩展目录。',
  'install.step3': '点击浏览器工具栏的 Prism Browser 图标，粘贴配对地址并点击「保存并连接」。',
  'toggle.offNotice': '已停用浏览器工具，重新开启前模型无法调用。',
  'toggle.onNotice': '已启用浏览器工具。',
  'error.load': '读取浏览器扩展状态失败：{detail}',
  'error.rotate': '轮换配对令牌失败：{detail}',
  'error.action': '操作失败：{detail}',
}

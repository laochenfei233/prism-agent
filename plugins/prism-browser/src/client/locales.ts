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
  | 'subtitle'
  | 'status.connected'
  | 'status.disconnected'
  | 'status.loading'
  | 'status.browserMeta'
  | 'status.sessions'
  | 'status.controlledTabs'
  | 'status.refresh'
  | 'pairing.title'
  | 'pairing.hint'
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
  | 'error.load'
  | 'error.rotate'

export const en: Record<BrowserLocaleKey, string> = {
  nav: 'Browser extension',
  title: 'Browser extension',
  subtitle: 'Connect your Chrome or Edge browser over local loopback WebSocket so Prism can operate tabs with your existing logins.',
  'status.connected': 'Extension connected',
  'status.disconnected': 'Extension not connected',
  'status.loading': 'Checking extension status…',
  'status.browserMeta': '{browser} · Extension v{version}',
  'status.sessions': 'Active sessions: {count}',
  'status.controlledTabs': 'Controlled tabs: {count}',
  'status.refresh': 'Refresh',
  'pairing.title': 'Pairing URL',
  'pairing.hint': 'Paste this URL into the Prism Browser extension popup. Keep it private — it grants local browser bridge access.',
  'pairing.unavailable': 'Web server origin is not available yet.',
  'pairing.copy': 'Copy pairing URL',
  'pairing.copied': 'Copied',
  'pairing.show': 'Reveal',
  'pairing.hide': 'Hide',
  'pairing.rotate': 'Rotate token',
  'pairing.rotating': 'Rotating…',
  'pairing.rotated': 'Token rotated. Active extension connections were disconnected; paste the new URL in the extension popup.',
  'pairing.fingerprint': 'Token fingerprint: {fingerprint}',
  'install.title': 'Install unpacked extension',
  'install.pathLabel': 'Extension folder',
  'install.copyPath': 'Copy path',
  'install.step1': 'Open chrome://extensions (or edge://extensions) and enable Developer mode.',
  'install.step2': 'Click "Load unpacked" and select the extension folder shown above.',
  'install.step3': 'Open the Prism Browser toolbar popup, paste the pairing URL, and click Save & connect.',
  'error.load': 'Failed to load browser extension status: {detail}',
  'error.rotate': 'Failed to rotate pairing token: {detail}',
}

export const zh: Record<BrowserLocaleKey, string> = {
  nav: '浏览器扩展',
  title: '浏览器扩展',
  subtitle: '通过本机回环 WebSocket 连接 Chrome / Edge 扩展，让 Prism 在保留现有登录态的前提下安全操作受控标签页。',
  'status.connected': '扩展已连接',
  'status.disconnected': '扩展未连接',
  'status.loading': '正在检查扩展状态…',
  'status.browserMeta': '{browser} · 扩展 v{version}',
  'status.sessions': '活跃会话：{count}',
  'status.controlledTabs': '受控标签页：{count}',
  'status.refresh': '刷新',
  'pairing.title': '配对地址',
  'pairing.hint': '将此地址粘贴到 Prism Browser 扩展弹窗中即可连接。请勿外泄，它包含本机桥接令牌。',
  'pairing.unavailable': '本地 Web 服务端口尚未就绪。',
  'pairing.copy': '复制配对地址',
  'pairing.copied': '已复制',
  'pairing.show': '显示',
  'pairing.hide': '隐藏',
  'pairing.rotate': '轮换令牌',
  'pairing.rotating': '轮换中…',
  'pairing.rotated': '令牌已轮换，已断开原有扩展连接；请在扩展弹窗中重新粘贴新的配对地址。',
  'pairing.fingerprint': '令牌指纹：{fingerprint}',
  'install.title': '加载未打包扩展',
  'install.pathLabel': '扩展目录',
  'install.copyPath': '复制路径',
  'install.step1': '在浏览器打开 chrome://extensions（或 edge://extensions）并开启「开发者模式」。',
  'install.step2': '点击「加载已解压的扩展程序」，选择上方显示的扩展目录。',
  'install.step3': '点击浏览器工具栏的 Prism Browser 图标，粘贴配对地址并点击「保存并连接」。',
  'error.load': '读取浏览器扩展状态失败：{detail}',
  'error.rotate': '轮换配对令牌失败：{detail}',
}

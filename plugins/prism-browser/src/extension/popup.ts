/**
 * Popup controller for the Prism Browser Chrome MV3 extension.
 * Handles one-time pairing-code quick connect, advanced full-URL pairing, live
 * connection status, active sessions/tabs list, click-to-focus, and Release All.
 * @module @prism/prism-browser/extension/popup
 */

import type { PopupStatusResponse } from './background.ts'
import type { PopupSessionView, PopupTabView } from './lease-manager.ts'

const POLL_INTERVAL_MS = 2_000

const versionEl = req<HTMLSpanElement>('version')
const statusCard = req<HTMLElement>('status-card')
const statusLabel = req<HTMLElement>('status-label')
const statusDetail = req<HTMLElement>('status-detail')
const refreshBtn = req<HTMLButtonElement>('refresh')
const pairingForm = req<HTMLFormElement>('pairing-form')
const codeInput = req<HTMLInputElement>('pairing-code')
const codeError = req<HTMLElement>('code-error')
const saveUrlBtn = req<HTMLButtonElement>('save-url')
const pairingInput = req<HTMLInputElement>('pairing-url')
const pairingError = req<HTMLElement>('pairing-error')
const disconnectBtn = req<HTMLButtonElement>('disconnect')
const sessionCount = req<HTMLSpanElement>('session-count')
const releaseAllBtn = req<HTMLButtonElement>('release-all')
const sessionsRoot = req<HTMLElement>('sessions')

let inputDirty = false
let polling = false
let lastStatus: PopupStatusResponse | undefined
let autoPairAttempt = false

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { window.setTimeout(resolve, ms) })

localize()

pairingInput.addEventListener('input', () => {
  inputDirty = true
  pairingError.hidden = true
})

codeInput.addEventListener('input', () => {
  codeError.hidden = true
})

pairingForm.addEventListener('submit', (event) => {
  event.preventDefault()
  void submitCode()
})

saveUrlBtn.addEventListener('click', () => {
  void submitPairing()
})

disconnectBtn.addEventListener('click', () => {
  void chrome.runtime.sendMessage<PopupStatusResponse>({ type: 'popup_disconnect' }).then((status) => {
    inputDirty = false
    pairingInput.value = ''
    render(status)
  })
})

refreshBtn.addEventListener('click', () => {
  void chrome.runtime.sendMessage<PopupStatusResponse>({ type: 'popup_reconnect' }).then(render)
})

releaseAllBtn.addEventListener('click', () => {
  void chrome.runtime.sendMessage<PopupStatusResponse>({ type: 'popup_release_all' }).then(render)
})

void pollStatus()

// Zero-input pairing: when the popup opens on an unpaired extension, probe the
// local Prism Host for an open discovery window (the user just opened Settings).
void (async (): Promise<void> => {
  await sleep(300)
  if (autoPairAttempt) return
  autoPairAttempt = true
  if (lastStatus === undefined || lastStatus.state === 'connected' || lastStatus.state === 'connecting') return
  statusDetail.textContent = t('autoPairing')
  const res = await chrome.runtime.sendMessage<PopupStatusResponse>({ type: 'popup_reconnect' })
  render(res)
})()

window.setInterval(() => { void pollStatus() }, POLL_INTERVAL_MS)

function t(key: string, subs?: string | string[]): string {
  return chrome.i18n.getMessage(key, subs) || key
}

function localize(): void {
  document.documentElement.lang = chrome.i18n.getUILanguage()
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset['i18n']
    if (key) el.textContent = t(key)
  }
  for (const el of document.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) {
    const key = el.dataset['i18nPlaceholder']
    if (key) el.placeholder = t(key)
  }
}

async function pollStatus(): Promise<void> {
  if (polling) return
  polling = true
  try {
    const status = await chrome.runtime.sendMessage<PopupStatusResponse>({ type: 'popup_status' })
    lastStatus = status
    render(status)
  } catch (error) {
    render({
      version: chrome.runtime.getManifest().version,
      state: 'disconnected',
      error: error instanceof Error ? error.message : String(error),
      pairingUrl: pairingInput.value,
      sessions: [],
    })
  } finally {
    polling = false
  }
}

async function submitCode(): Promise<void> {
  const result = await chrome.runtime.sendMessage<{ ok: boolean; error?: string; status: PopupStatusResponse }>({
    type: 'popup_connect_code',
    code: codeInput.value,
  })
  if (!result.ok && result.error) {
    codeError.textContent = result.error
    codeError.hidden = false
    render(result.status)
    return
  }
  codeError.hidden = true
  inputDirty = false
  codeInput.value = ''
  render(result.status)
}

async function submitPairing(): Promise<void> {
  const result = await chrome.runtime.sendMessage<{ ok: boolean; error?: string; status: PopupStatusResponse }>({
    type: 'popup_save_pairing',
    pairingUrl: pairingInput.value,
  })
  if (!result.ok && result.error) {
    pairingError.textContent = result.error
    pairingError.hidden = false
  } else {
    pairingError.hidden = true
    inputDirty = false
  }
  render(result.status)
}

function render(status: PopupStatusResponse): void {
  versionEl.textContent = `v${status.version}`
  if (!inputDirty && pairingInput.value !== status.pairingUrl) {
    pairingInput.value = status.pairingUrl
  }
  disconnectBtn.hidden = status.pairingUrl.length === 0

  statusCard.className = `status-card is-${status.state}`
  if (status.state === 'connected') {
    statusLabel.textContent = t('statusConnected')
    statusDetail.textContent = ''
    statusDetail.hidden = true
  } else if (status.state === 'connecting') {
    statusLabel.textContent = t('statusConnecting')
    statusDetail.textContent = t('statusConnectingDetail')
    statusDetail.hidden = false
  } else if (status.state === 'unconfigured') {
    statusLabel.textContent = t('statusUnconfigured')
    statusDetail.textContent = t('statusUnconfiguredDetail')
    statusDetail.hidden = false
  } else if (status.state === 'auth_error') {
    statusLabel.textContent = t('statusAuthError')
    statusDetail.textContent = status.error ?? t('statusAuthErrorDetail')
    statusDetail.hidden = false
  } else {
    statusLabel.textContent = t('statusDisconnected')
    statusDetail.textContent = status.error ?? t('statusDisconnectedDetail')
    statusDetail.hidden = false
  }

  sessionCount.textContent = String(status.sessions.length)
  const totalTabs = status.sessions.reduce((sum, s) => sum + s.tabs.length, 0)
  releaseAllBtn.hidden = totalTabs === 0

  if (status.sessions.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'empty'
    empty.textContent = status.state === 'connected' ? t('emptyConnected') : t('emptyDisconnected')
    sessionsRoot.replaceChildren(empty)
    return
  }

  sessionsRoot.replaceChildren(...status.sessions.map(renderSession))
}

function renderSession(session: PopupSessionView): HTMLElement {
  const card = document.createElement('article')
  card.className = 'session-card'

  const header = document.createElement('div')
  header.className = 'session-header'
  const idEl = document.createElement('span')
  idEl.className = 'session-id'
  idEl.textContent = compactId(session.id)
  idEl.title = session.id

  const badge = document.createElement('span')
  badge.className = 'tab-count'
  badge.textContent = session.tabs.length === 1 ? t('tabCountOne') : t('tabCountOther', String(session.tabs.length))
  header.append(idEl, badge)
  card.append(header)

  if (session.tabs.length === 0) {
    const none = document.createElement('p')
    none.className = 'session-empty'
    none.textContent = t('sessionNoTabs')
    card.append(none)
    return card
  }

  const list = document.createElement('div')
  list.className = 'tab-list'
  list.append(...session.tabs.map(renderTab))
  card.append(list)
  return card
}

function renderTab(tab: PopupTabView): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'tab-row'
  btn.addEventListener('click', () => {
    void chrome.runtime.sendMessage<{ focused: boolean }>({ type: 'popup_focus_tab', tabId: tab.id }).then((res) => {
      if (res.focused) window.close()
    })
  })

  const info = document.createElement('span')
  info.className = 'tab-info'
  const title = document.createElement('span')
  title.className = 'tab-title'
  title.textContent = tab.title || t('untitledTab')
  const host = document.createElement('span')
  host.className = 'tab-host'
  host.textContent = hostnameOf(tab.url) || tab.url || `Tab ${String(tab.id)}`
  info.append(title, host)

  const tag = document.createElement('span')
  tag.className = `tab-tag${tab.selected && tab.windowFocused ? ' is-active' : ''}`
  tag.textContent = tab.selected && tab.windowFocused
    ? t('tabCurrent')
    : tab.kind === 'agent_created'
      ? t('tabOpened')
      : t('tabClaimed')

  btn.append(info, tag)
  return btn
}

function compactId(id: string): string {
  return id.length <= 20 ? id : `${id.slice(0, 10)}…${id.slice(-6)}`
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, '')
  } catch (error) {
    void error // Unparseable URL falls back to raw string.
    return ''
  }
}

function req<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing popup element #${id}`)
  return el as T
}

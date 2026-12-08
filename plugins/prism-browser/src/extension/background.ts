/**
 * Chrome MV3 service worker for Prism Browser.
 *
 * Connects to the local Prism Host WebSocket bridge using the pairing URL saved
 * in `chrome.storage.local`, dispatches session channel lifecycle and commands
 * to {@link LeaseManager}, keeps connections alive via `chrome.alarms`, and
 * answers popup status/control messages.
 *
 * @module @prism/prism-browser/extension/background
 */

import {
  BROWSER_LIMITS,
  BROWSER_PROTOCOL_VERSION,
  browserProviderError,
  errorValue,
  isRecord,
  type ExtensionToHostMessage,
} from '../protocol.ts'
import { LeaseManager, type PopupSessionView } from './lease-manager.ts'

const PAIRING_URL_KEY = 'prismBrowserPairingUrl'
const RECONNECT_ALARM = 'prism-browser-reconnect'
const INITIAL_BACKOFF_MS = 2_000
const MAX_BACKOFF_MS = 30_000

type ConnectionState = 'unconfigured' | 'connecting' | 'connected' | 'disconnected' | 'auth_error'

export interface PopupStatusResponse {
  readonly version: string
  readonly state: ConnectionState
  readonly error: string | null
  readonly pairingUrl: string
  readonly sessions: readonly PopupSessionView[]
}

const manager = new LeaseManager()
const initialization = manager.initialize()

let socket: WebSocket | undefined
let ready = false
let pairingUrl = ''
let state: ConnectionState = 'unconfigured'
let lastError: string | null = null
let backoffMs = INITIAL_BACKOFF_MS
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
const inflight = new Set<number>()

/**
 * Validate that a user-entered pairing URL targets a local loopback Prism Host
 * `/prism-browser/ws` endpoint with a non-empty `token` query parameter.
 * @param raw - raw pairing URL pasted by the user.
 * @returns normalized URL string or `{ error }`.
 */
export function validatePairingUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { ok: false, error: 'Pairing URL is required.' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    void error // Invalid URL syntax reported to popup UI.
    return { ok: false, error: 'Invalid pairing URL.' }
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'Pairing URL must start with ws:// or wss://.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    return { ok: false, error: 'Pairing URL must target localhost / 127.0.0.1 / [::1].' }
  }
  if (parsed.pathname !== '/prism-browser/ws') {
    return { ok: false, error: 'Pairing URL path must be /prism-browser/ws.' }
  }
  const token = parsed.searchParams.get('token')
  if (!token || token.length < 16) {
    return { ok: false, error: 'Pairing URL is missing a valid token parameter.' }
  }
  return { ok: true, url: parsed.href }
}

function detectBrowserIdentity(): { family: string; name: string } {
  const ua = navigator.userAgent.toLowerCase()
  const brands = (navigator.userAgentData?.brands ?? [])
    .map(b => b.brand)
    .filter(b => !/^Not.A.Brand$/u.test(b))
  const brandName = brands.find(b => b !== 'Chromium') ?? brands[0]
  if (ua.includes('edg/')) return { family: 'edge', name: brandName ?? 'Microsoft Edge' }
  if (ua.includes('arc/')) return { family: 'arc', name: brandName ?? 'Arc' }
  return { family: 'chrome', name: brandName ?? 'Google Chrome' }
}

function send(ws: WebSocket, message: ExtensionToHostMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return
  try {
    ws.send(JSON.stringify(message))
  } catch (error) {
    void error // Closed socket transitions through onclose cleanup.
  }
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }
}

function scheduleReconnect(): void {
  if (!pairingUrl || state === 'auth_error' || reconnectTimer !== undefined) return
  const delay = backoffMs
  backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined
    void connect()
  }, delay)
}

async function connect(): Promise<void> {
  await initialization
  if (!pairingUrl) {
    state = 'unconfigured'
    lastError = null
    return
  }
  if (socket !== undefined && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return
  }
  clearReconnectTimer()
  state = 'connecting'
  lastError = null
  ready = false

  let ws: WebSocket
  try {
    ws = new WebSocket(pairingUrl)
  } catch (error) {
    state = 'disconnected'
    lastError = error instanceof Error ? error.message : String(error)
    scheduleReconnect()
    return
  }

  socket = ws
  ws.addEventListener('open', () => {
    if (socket !== ws) return
    const browser = detectBrowserIdentity()
    send(ws, {
      type: 'provider_hello',
      protocol: BROWSER_PROTOCOL_VERSION,
      extension_id: chrome.runtime.id,
      extension_version: chrome.runtime.getManifest().version,
      browser_family: browser.family,
      browser_name: browser.name,
    })
  })

  ws.addEventListener('message', (event) => {
    if (socket !== ws || typeof event.data !== 'string') return
    void handleHostMessage(ws, event.data)
  })

  ws.addEventListener('close', (event) => {
    if (socket !== ws) return
    socket = undefined
    ready = false
    void manager.cleanupAll()
    if (event.code === 4001) {
      state = 'auth_error'
      lastError = 'Pairing token was rejected or rotated. Paste the updated pairing URL from Prism Settings.'
      return
    }
    if (!pairingUrl) {
      state = 'unconfigured'
      lastError = null
      return
    }
    state = 'disconnected'
    lastError = event.reason || `Disconnected (code ${String(event.code)})`
    scheduleReconnect()
  })

  ws.addEventListener('error', () => {
    if (socket !== ws) return
    lastError = 'Cannot reach Prism Host. Check that Prism is running and the port matches.'
  })
}

async function handleHostMessage(ws: WebSocket, raw: string): Promise<void> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    void error // Ignore malformed host frames.
    return
  }
  if (!isRecord(parsed) || typeof parsed['type'] !== 'string') return

  switch (parsed['type']) {
    case 'provider_hello_ack': {
      if (parsed['protocol'] !== BROWSER_PROTOCOL_VERSION) {
        ws.close(4002, 'protocol_mismatch')
        return
      }
      ready = true
      state = 'connected'
      lastError = null
      backoffMs = INITIAL_BACKOFF_MS
      return
    }
    case 'ping': {
      send(ws, { type: 'pong' })
      return
    }
    case 'channel_open': {
      if (!ready || typeof parsed['channel_epoch'] !== 'string') return
      const opened = manager.openChannel(
        parsed['channel_epoch'],
        typeof parsed['lease_ttl_ms'] === 'number' ? parsed['lease_ttl_ms'] : undefined,
        typeof parsed['session_id'] === 'string' ? parsed['session_id'] : undefined,
      )
      if (!opened) {
        send(ws, {
          type: 'channel_closed',
          channel_epoch: parsed['channel_epoch'],
          reason: 'channel_epoch_reused',
        })
      }
      return
    }
    case 'channel_renew': {
      if (!ready || typeof parsed['channel_epoch'] !== 'string') return
      manager.renewChannel(
        parsed['channel_epoch'],
        typeof parsed['lease_deadline_ms'] === 'number' ? parsed['lease_deadline_ms'] : BROWSER_LIMITS.defaultLeaseTtlMs,
      )
      return
    }
    case 'cancel': {
      if (!ready || typeof parsed['channel_epoch'] !== 'string' || typeof parsed['command_id'] !== 'number') return
      manager.cancel(parsed['channel_epoch'], parsed['command_id'])
      return
    }
    case 'channel_close': {
      if (!ready || typeof parsed['channel_epoch'] !== 'string') return
      const summary = await manager.cleanupChannel(parsed['channel_epoch'])
      if (socket === ws && ready) {
        send(ws, {
          type: 'channel_close_ack',
          channel_epoch: parsed['channel_epoch'],
          ...summary,
        })
      }
      return
    }
    case 'command': {
      if (
        !ready
        || typeof parsed['command_id'] !== 'number'
        || typeof parsed['channel_epoch'] !== 'string'
        || typeof parsed['method'] !== 'string'
      ) {
        return
      }
      await runCommand(
        ws,
        parsed['command_id'],
        parsed['channel_epoch'],
        parsed['method'],
        isRecord(parsed['params']) ? parsed['params'] : {},
      )
      return
    }
  }
}

async function runCommand(
  ws: WebSocket,
  commandId: number,
  channelEpoch: string,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  if (inflight.size >= BROWSER_LIMITS.maxInflightCommands) {
    send(ws, {
      type: 'provider_result',
      command_id: commandId,
      ok: false,
      error: {
        code: 'resource_exhausted',
        message: 'Extension command queue is full',
        retryable: true,
        outcome: 'not_started',
      },
    })
    return
  }
  inflight.add(commandId)
  let response: ExtensionToHostMessage
  try {
    if (!channelEpoch) throw browserProviderError('unavailable', 'the browser session channel is not active')
    const result = await manager.execute(channelEpoch, commandId, method, params)
    response = { type: 'provider_result', command_id: commandId, ok: true, result: result ?? null }
  } catch (error) {
    response = { type: 'provider_result', command_id: commandId, ok: false, error: errorValue(error) }
  } finally {
    inflight.delete(commandId)
  }
  if (socket === ws && ready) {
    send(ws, response)
  }
}

async function buildPopupStatus(): Promise<PopupStatusResponse> {
  return {
    version: chrome.runtime.getManifest().version,
    state,
    error: lastError,
    pairingUrl,
    sessions: await manager.popupSessions(),
  }
}

async function saveAndConnect(rawUrl: string): Promise<{ ok: boolean; error?: string; status: PopupStatusResponse }> {
  const checked = validatePairingUrl(rawUrl)
  if (!checked.ok) {
    return { ok: false, error: checked.error, status: await buildPopupStatus() }
  }
  pairingUrl = checked.url
  await chrome.storage.local.set({ [PAIRING_URL_KEY]: pairingUrl })
  clearReconnectTimer()
  backoffMs = INITIAL_BACKOFF_MS
  if (socket !== undefined) {
    const old = socket
    socket = undefined
    ready = false
    old.close(1000, 'reconfigured')
  }
  await manager.cleanupAll()
  state = 'connecting'
  lastError = null
  void connect()
  return { ok: true, status: await buildPopupStatus() }
}

async function disconnectAndClear(): Promise<PopupStatusResponse> {
  pairingUrl = ''
  clearReconnectTimer()
  await chrome.storage.local.remove(PAIRING_URL_KEY)
  if (socket !== undefined) {
    const old = socket
    socket = undefined
    ready = false
    old.close(1000, 'user_disconnected')
  }
  await manager.cleanupAll()
  state = 'unconfigured'
  lastError = null
  return buildPopupStatus()
}

// ── Chrome MV3 event wiring ─────────────────────────────────────────────────

void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 1 }).catch(() => undefined)
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== RECONNECT_ALARM) return
  if (pairingUrl && state !== 'connected' && state !== 'auth_error') {
    void connect()
  }
})

chrome.tabs.onRemoved.addListener((tabId) => {
  void manager.handleTabRemoved(tabId).catch(() => undefined)
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    void manager.handleTabUpdated(tabId).catch(() => undefined)
  }
})

chrome.debugger.onDetach.addListener((source, reason) => {
  if (typeof source.tabId === 'number') {
    void manager.handleDebuggerDetached(source.tabId, reason).catch(() => undefined)
  }
})

chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
  if (!isRecord(raw) || typeof raw['type'] !== 'string') return false
  switch (raw['type']) {
    case 'popup_status':
      void buildPopupStatus().then(sendResponse)
      return true
    case 'popup_save_pairing':
      void saveAndConnect(typeof raw['pairingUrl'] === 'string' ? raw['pairingUrl'] : '').then(sendResponse)
      return true
    case 'popup_disconnect':
      void disconnectAndClear().then(sendResponse)
      return true
    case 'popup_reconnect':
      clearReconnectTimer()
      backoffMs = INITIAL_BACKOFF_MS
      if (state === 'auth_error') state = 'disconnected'
      void connect().then(() => buildPopupStatus()).then(sendResponse)
      return true
    case 'popup_release_all':
      void manager.cleanupAll().then(() => buildPopupStatus()).then(sendResponse)
      return true
    case 'popup_focus_tab':
      if (typeof raw['tabId'] !== 'number') return false
      void manager.focusControlledTab(raw['tabId']).then(focused => sendResponse({ focused }))
      return true
    default:
      return false
  }
})

// Boot: load saved pairing URL and connect if configured.
void chrome.storage.local.get(PAIRING_URL_KEY).then((stored) => {
  const saved = stored[PAIRING_URL_KEY]
  if (typeof saved === 'string' && saved.length > 0) {
    pairingUrl = saved
    void connect()
  }
})

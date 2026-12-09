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
import { validatePairingUrl } from './pairing.ts'

export { validatePairingUrl } from './pairing.ts'

const PAIRING_URL_KEY = 'prismBrowserPairingUrl'
const LAST_PORT_KEY = 'prismBrowserLastPort'
const RECONNECT_ALARM = 'prism-browser-reconnect'
const INITIAL_BACKOFF_MS = 2_000
const MAX_BACKOFF_MS = 30_000

/** Candidate local ports for the Prism Host, tried in order by the quick-connect code flow. */
const QUICK_CONNECT_PORTS: readonly number[] = [38081, 3080, 3081, 3082, 3083, 3084, 3085]

type ConnectionState = 'unconfigured' | 'connecting' | 'connected' | 'disconnected' | 'auth_error'

export interface PopupStatusResponse {
  readonly version: string
  readonly state: ConnectionState
  readonly error: string | null
  readonly pairingUrl: string
  readonly sessions: readonly PopupSessionView[]
}

let socket: WebSocket | undefined
let ready = false
let pairingUrl = ''
let pairingUrlMutated = false
let state: ConnectionState = 'unconfigured'
let lastError: string | null = null
let backoffMs = INITIAL_BACKOFF_MS
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
const inflight = new Set<number>()

const manager = new LeaseManager({
  onChannelClosed(channelEpoch, reason) {
    if (socket !== undefined && ready) {
      send(socket, { type: 'channel_closed', channel_epoch: channelEpoch, reason })
    }
  },
  onTabsChanged(controlledTabs) {
    if (socket !== undefined && ready) {
      send(socket, { type: 'tabs_state', controlled_tabs: controlledTabs })
    }
  },
})
const initialization = manager.initialize()

const bootReady: Promise<void> = chrome.storage.local.get(PAIRING_URL_KEY)
  .then((stored) => {
    if (pairingUrlMutated) return
    const saved = stored[PAIRING_URL_KEY]
    if (typeof saved === 'string' && saved.length > 0) {
      pairingUrl = saved
    }
  })
  .catch((error: unknown) => {
    void error // Storage read failure leaves pairing unconfigured until user configures it.
  })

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
  await Promise.all([initialization, bootReady])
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
      send(ws, { type: 'tabs_state', controlled_tabs: manager.controlledTabCount })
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
  await bootReady
  return {
    version: chrome.runtime.getManifest().version,
    state,
    error: lastError,
    pairingUrl,
    sessions: await manager.popupSessions(),
  }
}

/**
 * Zero-input pairing: probe candidate local ports for an open discovery
 * window (`GET /prism-browser/discover`, loopback-only, window-gated by the
 * Settings page) and adopt the offered pairing URL.
 * @returns popup-visible result plus refreshed status.
 */
async function autoDiscoverAndConnect(): Promise<{ ok: boolean; error?: string; status: PopupStatusResponse }> {
  await bootReady
  const saved = await chrome.storage.local.get(LAST_PORT_KEY)
  const savedPort = typeof saved[LAST_PORT_KEY] === 'number' ? saved[LAST_PORT_KEY] as number : 0
  const ports = [...new Set<number>([
    ...(savedPort > 0 ? [savedPort] : []),
    ...QUICK_CONNECT_PORTS,
  ])]

  clearReconnectTimer()
  state = 'connecting'
  lastError = null

  for (const port of ports) {
    const offerUrl = `http://127.0.0.1:${String(port)}/prism-browser/discover`
    const outcome = await new Promise<{ kind: 'issued'; pairingUrl: string } | { kind: 'failed'; reason: string }>((resolve) => {
      const timer = setTimeout(() => resolve({ kind: 'failed', reason: 'timeout' }), 2_000)
      try {
        fetch(offerUrl, { signal: AbortSignal.timeout(1_800) })
          .then(async (response) => {
            if (!response.ok) {
              clearTimeout(timer)
              resolve({ kind: 'failed', reason: `http ${String(response.status)}` })
              return
            }
            const offer = (await response.json()) as { pairing_url?: string }
            if (typeof offer['pairing_url'] !== 'string' || offer['pairing_url'].length === 0) {
              clearTimeout(timer)
              resolve({ kind: 'failed', reason: 'no pairing_url in offer' })
              return
            }
            // Claim the offer with a code-less socket on the WS path of the same port.
            const claimed = new WebSocket(offer['pairing_url'])
            claimed.addEventListener('open', () => {
              const identity = detectBrowserIdentity()
              send(claimed, {
                type: 'provider_hello',
                protocol: BROWSER_PROTOCOL_VERSION,
                extension_id: chrome.runtime.id,
                extension_version: chrome.runtime.getManifest().version,
                browser_family: identity.family,
                browser_name: identity.name,
              })
            })
            claimed.addEventListener('message', (event) => {
              if (typeof event.data !== 'string') return
              try {
                const frame = JSON.parse(event.data) as Record<string, unknown>
                if (frame['type'] === 'provider_hello_ack') {
                  clearTimeout(timer)
                  resolve({ kind: 'issued', pairingUrl: offer['pairing_url']! })
                }
              } catch (error) {
                void error // Non-JSON frames cannot carry handshake data.
              }
            })
            claimed.addEventListener('close', (event) => {
              clearTimeout(timer)
              resolve({ kind: 'failed', reason: `claim close ${String(event.code)}` })
            })
            claimed.addEventListener('error', () => {
              clearTimeout(timer)
              resolve({ kind: 'failed', reason: 'claim error' })
            })
          })
          .catch((cause: unknown) => {
            clearTimeout(timer)
            resolve({ kind: 'failed', reason: cause instanceof Error ? cause.message : String(cause) })
          })
      } catch (error) {
        clearTimeout(timer)
        resolve({ kind: 'failed', reason: error instanceof Error ? error.message : String(error) })
      }
    })
    if (outcome.kind === 'issued') {
      pairingUrlMutated = true
      pairingUrl = outcome.pairingUrl
      await chrome.storage.local.set({ [PAIRING_URL_KEY]: pairingUrl, [LAST_PORT_KEY]: port })
      backoffMs = INITIAL_BACKOFF_MS
      void connect()
      return { ok: true, status: await buildPopupStatus() }
    }
  }

  state = pairingUrl ? 'connecting' : 'disconnected'
  lastError = null
  return { ok: false, status: await buildPopupStatus() }
}

/**
 * Quick-connect with a one-time pairing code: try candidate local ports with
 * `ws://127.0.0.1:<port>/prism-browser/ws?code=<code>`; the host admits the
 * socket and replies `pairing_issued` carrying the durable pairing URL, which
 * is persisted for all future token reconnects.
 * @param rawCode - user-typed pairing code (dashes optional).
 * @returns popup-visible result plus refreshed status.
 */
async function connectByCode(rawCode: string): Promise<{ ok: boolean; error?: string; status: PopupStatusResponse }> {
  await bootReady
  const normalized = rawCode.trim().replaceAll(/[\s-]/gu, '').toUpperCase()
  if (!/^[A-Z0-9]{8}$/u.test(normalized)) {
    return { ok: false, error: '配对码应为 8 位字母数字（连字符可省略）。', status: await buildPopupStatus() }
  }
  const saved = await chrome.storage.local.get(LAST_PORT_KEY)
  const savedPort = typeof saved[LAST_PORT_KEY] === 'number' ? saved[LAST_PORT_KEY] as number : 0
  const ports = [...new Set<number>([
    ...(savedPort > 0 ? [savedPort] : []),
    ...QUICK_CONNECT_PORTS,
  ])]

  clearReconnectTimer()
  state = 'connecting'
  lastError = null

  const reasons: string[] = []
  for (const port of ports) {
    const wsHref = `ws://127.0.0.1:${String(port)}/prism-browser/ws?code=${encodeURIComponent(normalized)}`
    const outcome = await new Promise<{ kind: 'issued'; pairingUrl: string } | { kind: 'failed'; reason: string }>((resolve) => {
      let probe: WebSocket | undefined
      const timer = setTimeout(() => {
        probe?.close(4000, 'timeout')
        reasons.push(`${String(port)}: timeout`)
        resolve({ kind: 'failed', reason: 'timeout' })
      }, 3_500)
      const finish = (result: { kind: 'issued'; pairingUrl: string } | { kind: 'failed'; reason: string }): void => {
        clearTimeout(timer)
        probe = undefined
        resolve(result)
      }
      try {
        const opened = new WebSocket(wsHref)
        probe = opened
        opened.addEventListener('open', () => {
          const identity = detectBrowserIdentity()
          send(opened, {
            type: 'provider_hello',
            protocol: BROWSER_PROTOCOL_VERSION,
            extension_id: chrome.runtime.id,
            extension_version: chrome.runtime.getManifest().version,
            browser_family: identity.family,
            browser_name: identity.name,
          })
        })
        opened.addEventListener('message', (event) => {
          if (typeof event.data !== 'string') return
          try {
            const frame = JSON.parse(event.data) as Record<string, unknown>
            if (frame['type'] === 'pairing_issued' && typeof frame['pairing_url'] === 'string') {
              finish({ kind: 'issued', pairingUrl: frame['pairing_url'] })
            }
          } catch (error) {
            void error // Non-JSON frames cannot carry pairing data.
          }
        })
        opened.addEventListener('close', (event) => {
          reasons.push(`${String(port)}: close ${String(event.code)}`)
          finish({ kind: 'failed', reason: `close ${String(event.code)}` })
        })
        opened.addEventListener('error', () => {
          // Connection refused / wrong host: fall through to the next port via close.
        })
      } catch (error) {
        clearTimeout(timer)
        resolve({ kind: 'failed', reason: error instanceof Error ? error.message : String(error) })
      }
    })
    if (outcome.kind === 'issued') {
      pairingUrlMutated = true
      pairingUrl = outcome.pairingUrl
      await chrome.storage.local.set({ [PAIRING_URL_KEY]: pairingUrl, [LAST_PORT_KEY]: port })
      backoffMs = INITIAL_BACKOFF_MS
      // Drop the code socket; the regular token flow reconnects immediately.
      if (socket === undefined) {
        socket = undefined
        ready = false
      }
      void connect()
      return { ok: true, status: await buildPopupStatus() }
    }
  }

  state = 'disconnected'
  lastError = `未能在本机端口上找到 Prism Host（${reasons.join(', ')}），请确认 Prism 正在运行。`
  return { ok: false, error: lastError, status: await buildPopupStatus() }
}

async function saveAndConnect(rawUrl: string): Promise<{ ok: boolean; error?: string; status: PopupStatusResponse }> {
  await bootReady
  const checked = validatePairingUrl(rawUrl)
  if (!checked.ok) {
    return { ok: false, error: checked.error, status: await buildPopupStatus() }
  }
  pairingUrlMutated = true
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
  await manager.cleanupAll('host_close')
  state = 'connecting'
  lastError = null
  void connect()
  return { ok: true, status: await buildPopupStatus() }
}

async function disconnectAndClear(): Promise<PopupStatusResponse> {
  await bootReady
  pairingUrlMutated = true
  pairingUrl = ''
  clearReconnectTimer()
  await chrome.storage.local.remove(PAIRING_URL_KEY)
  if (socket !== undefined) {
    const old = socket
    socket = undefined
    ready = false
    old.close(1000, 'user_disconnected')
  }
  await manager.cleanupAll('host_close')
  state = 'unconfigured'
  lastError = null
  return buildPopupStatus()
}

// ── Chrome MV3 event wiring ─────────────────────────────────────────────────

void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 1 }).catch((error: unknown) => {
  void error // Alarm registration failure is non-fatal; immediate reconnect still runs.
})
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== RECONNECT_ALARM) return
  void bootReady.then(() => {
    if (pairingUrl && state !== 'connected' && state !== 'auth_error') {
      void connect()
    }
  })
})

chrome.tabs.onRemoved.addListener((tabId) => {
  void manager.handleTabRemoved(tabId).catch((error: unknown) => {
    void error // Tab removal cleanup is best-effort.
  })
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    void manager.handleTabUpdated(tabId).catch((error: unknown) => {
      void error // Post-navigation marker refresh is best-effort.
    })
  }
})

chrome.debugger.onDetach.addListener((source, reason) => {
  if (typeof source.tabId === 'number') {
    void manager.handleDebuggerDetached(source.tabId, reason).catch((error: unknown) => {
      void error // Detach handling is best-effort.
    })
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
    case 'popup_connect_code':
      void connectByCode(typeof raw['code'] === 'string' ? raw['code'] : '').then(sendResponse)
      return true
    case 'popup_disconnect':
      void disconnectAndClear().then(sendResponse)
      return true
    case 'popup_reconnect':
      clearReconnectTimer()
      backoffMs = INITIAL_BACKOFF_MS
      if (state === 'auth_error') state = 'disconnected'
      void bootReady.then(async () => {
        if (!ready && !pairingUrl) {
          // Fresh machine or rotated host: try zero-input discovery first.
          const attempt = await autoDiscoverAndConnect()
          if (attempt.ok) return attempt
        }
        void connect()
        return buildPopupStatus()
      }).then(sendResponse)
      return true
    case 'popup_release_all':
      void manager.cleanupAll('user_released').then(() => buildPopupStatus()).then(sendResponse)
      return true
    case 'popup_focus_tab':
      if (typeof raw['tabId'] !== 'number') return false
      void manager.focusControlledTab(raw['tabId']).then(focused => sendResponse({ focused }))
      return true
    default:
      return false
  }
})

// Boot: connect once stored pairing URL is loaded.
void bootReady.then(() => {
  if (pairingUrl) void connect()
})

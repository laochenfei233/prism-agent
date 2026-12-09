/**
 * Host WebSocket bridge for the Prism Browser Chrome MV3 extension.
 *
 * Accepts authenticated upgrades on `/prism-browser/ws`, verifies the extension's
 * `provider_hello` handshake, multiplexes per-Session `channel_epoch` leases with
 * periodic renewal, forwards commands with cooperative `AbortSignal` cancellation
 * and bounded timeouts, and tears down cleanly on disconnect or disposal.
 *
 * @module @prism/prism-browser/bridge
 */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import {
  BROWSER_LIMITS,
  BROWSER_PROTOCOL_VERSION,
  isRecord,
  type BrowserProviderErrorValue,
  type ChannelCleanupSummary,
  type HostToExtensionMessage,
  type ProviderHelloMessage,
} from './protocol.ts'
import type { ConnectedBrowserView } from './routes.ts'

/** Closed set of bridge-level HarnessError codes exposed to tools and callers. */
export type BrowserBridgeErrorCode =
  | 'BROWSER_EXTENSION_NOT_CONNECTED'
  | 'BROWSER_EXTENSION_DISCONNECTED'
  | 'BROWSER_COMMAND_TIMEOUT'
  | 'BROWSER_COMMAND_FAILED'

/** Typed bridge failure surfaced through `HarnessError`. */
export class BrowserBridgeError extends HarnessError {
  readonly wireCode?: string

  constructor(
    message: string,
    code: BrowserBridgeErrorCode,
    options?: { cause?: unknown; wireCode?: string },
  ) {
    super(message, code, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'BrowserBridgeError'
    if (options?.wireCode !== undefined) this.wireCode = options.wireCode
  }
}

/** Configuration resolved once for the WebSocket bridge. */
export interface BridgeOptions {
  readonly leaseTtlMs: number
  readonly commandTimeoutMs: number
  readonly handshakeTimeoutMs?: number
  readonly closeAckGraceMs?: number
  readonly onWarn?: (message: string, error?: unknown) => void
}

interface PendingCommand {
  readonly channelEpoch: string
  readonly resolve: (result: unknown) => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
}

interface ActiveChannel {
  readonly channelEpoch: string
  readonly sessionId: string
  readonly connection: ActiveConnection
  readonly renewTimer: ReturnType<typeof setInterval>
  closed: boolean
}

interface ActiveConnection {
  readonly socket: WebSocket
  readonly providerEpoch: string
  readonly extensionId: string
  readonly extensionVersion: string
  readonly browserFamily: string
  readonly browserName: string
  readonly connectedAt: string
  controlledTabs: number
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000
const DEFAULT_CLOSE_ACK_GRACE_MS = 3_000

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function parseHello(raw: Record<string, unknown>): ProviderHelloMessage | undefined {
  if (raw['type'] !== 'provider_hello') return undefined
  if (raw['protocol'] !== BROWSER_PROTOCOL_VERSION) return undefined
  if (typeof raw['extension_id'] !== 'string' || raw['extension_id'].length === 0) return undefined
  if (typeof raw['extension_version'] !== 'string' || raw['extension_version'].length === 0) return undefined
  if (typeof raw['browser_family'] !== 'string' || raw['browser_family'].length === 0) return undefined
  if (typeof raw['browser_name'] !== 'string' || raw['browser_name'].length === 0) return undefined
  return {
    type: 'provider_hello',
    protocol: BROWSER_PROTOCOL_VERSION,
    extension_id: raw['extension_id'],
    extension_version: raw['extension_version'],
    browser_family: raw['browser_family'],
    browser_name: raw['browser_name'],
  }
}

const WIRE_ERROR_CODES: ReadonlySet<string> = new Set<BrowserProviderErrorValue['code']>([
  'invalid_params',
  'url_not_allowed',
  'claim_required',
  'tab_not_found',
  'tab_not_owned',
  'stale_tab',
  'unavailable',
  'deadline_exceeded',
  'cancelled',
  'unsupported_method',
  'resource_exhausted',
  'internal',
])

function isWireErrorCode(value: string): value is BrowserProviderErrorValue['code'] {
  return WIRE_ERROR_CODES.has(value)
}

function parseWireError(raw: unknown): BrowserProviderErrorValue {
  if (isRecord(raw) && typeof raw['code'] === 'string' && typeof raw['message'] === 'string') {
    const outcome = raw['outcome'] === 'not_started' || raw['outcome'] === 'applied' ? raw['outcome'] : 'unknown'
    return {
      code: isWireErrorCode(raw['code']) ? raw['code'] : 'internal',
      message: raw['message'],
      retryable: raw['retryable'] === true,
      outcome,
    }
  }
  return { code: 'internal', message: 'Extension returned a malformed error payload', retryable: false, outcome: 'unknown' }
}

function abortError(reason: unknown): Error {
  if (reason instanceof Error) return reason
  const error = new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'Browser command cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Manages the active browser extension WebSocket connection and per-session channels.
 */
export class BrowserExtensionBridge {
  private readonly wss: WebSocketServer
  private readonly handshakeTimeoutMs: number
  private readonly closeAckGraceMs: number
  private readonly pendingSockets = new Set<WebSocket>()
  private readonly channels = new Map<string, ActiveChannel>()
  private readonly pendingCommands = new Map<number, PendingCommand>()
  private readonly closeAcks = new Map<string, (summary: ChannelCleanupSummary) => void>()
  private connection: ActiveConnection | undefined
  private nextCommandId = 1
  private disposed = false

  constructor(private readonly options: BridgeOptions) {
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
    this.closeAckGraceMs = options.closeAckGraceMs ?? DEFAULT_CLOSE_ACK_GRACE_MS
    this.wss = new WebSocketServer({ noServer: true, maxPayload: BROWSER_LIMITS.frameBytes })
  }

  /** Whether a handshaked browser extension is currently connected and open. */
  get connected(): boolean {
    return !this.disposed && this.connection !== undefined && this.connection.socket.readyState === WebSocket.OPEN
  }

  /** Snapshot of the connected browser extension for UI/status diagnostics. */
  browserView(): ConnectedBrowserView | null {
    if (!this.connected || this.connection === undefined) return null
    return {
      extensionId: this.connection.extensionId,
      extensionVersion: this.connection.extensionVersion,
      browserFamily: this.connection.browserFamily,
      browserName: this.connection.browserName,
      connectedAt: this.connection.connectedAt,
      activeSessions: this.channels.size,
      controlledTabs: this.connection.controlledTabs,
    }
  }

  /**
   * Accept an already-authorized HTTP upgrade on `/prism-browser/ws`.
   * @param request - incoming HTTP upgrade request.
   * @param socket - upgraded TCP socket.
   * @param head - initial buffered bytes after HTTP headers.
   * @param pairing - when the socket authenticated with a one-time pairing code,
   *   the durable pairing URL to hand the extension after the handshake.
   */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, pairing?: { readonly pairingUrl: string }): void {
    if (this.disposed) {
      socket.destroy()
      return
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.attachSocket(ws, pairing)
    })
  }

  /**
   * Open a new session-scoped `channel_epoch` on the currently connected extension.
   * @param sessionId - durable session id displayed in the extension popup.
   * @returns the new `channel_epoch` identifier.
   */
  openChannel(sessionId: string): string {
    const conn = this.requireConnection()
    const channelEpoch = randomUUID()
    const ttl = Math.min(BROWSER_LIMITS.maxLeaseTtlMs, Math.max(3_000, this.options.leaseTtlMs))
    const renewIntervalMs = Math.max(1_000, Math.floor(ttl / 3))
    const renewTimer = setInterval(() => {
      const active = this.channels.get(channelEpoch)
      if (active === undefined || active.closed || this.connection !== active.connection) {
        clearInterval(renewTimer)
        return
      }
      this.sendFrame(active.connection.socket, {
        type: 'channel_renew',
        channel_epoch: channelEpoch,
        lease_deadline_ms: ttl,
      })
    }, renewIntervalMs)
    renewTimer.unref?.()

    const channel: ActiveChannel = {
      channelEpoch,
      sessionId,
      connection: conn,
      renewTimer,
      closed: false,
    }
    this.channels.set(channelEpoch, channel)
    this.sendFrame(conn.socket, {
      type: 'channel_open',
      channel_epoch: channelEpoch,
      session_id: sessionId,
      lease_ttl_ms: ttl,
    })
    return channelEpoch
  }

  /**
   * Check whether a previously opened channel is still live on the current connection.
   * @param channelEpoch - channel epoch returned by {@link openChannel}.
   * @returns true if commands can still be sent on this channel.
   */
  isChannelActive(channelEpoch: string): boolean {
    const channel = this.channels.get(channelEpoch)
    return channel !== undefined
      && !channel.closed
      && this.connection === channel.connection
      && channel.connection.socket.readyState === WebSocket.OPEN
  }

  /**
   * Send one command on an active session channel and await its wire result.
   * @param channelEpoch - active session channel epoch.
   * @param method - extension RPC method name.
   * @param params - validated command parameter record.
   * @param signal - caller cancellation signal.
   * @param timeoutMs - optional per-call timeout override.
   * @returns raw result payload from the extension.
   */
  sendCommand(
    channelEpoch: string,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs: number = this.options.commandTimeoutMs,
  ): Promise<unknown> {
    if (signal.aborted) return Promise.reject(abortError(signal.reason))
    const channel = this.channels.get(channelEpoch)
    if (channel === undefined || channel.closed || this.connection !== channel.connection || channel.connection.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new BrowserBridgeError(
        'Browser extension session channel is not active. Reconnect the Prism Browser extension and inspect tabs before retrying.',
        'BROWSER_EXTENSION_DISCONNECTED',
      ))
    }
    if (this.pendingCommands.size >= BROWSER_LIMITS.maxInflightCommands) {
      return Promise.reject(new BrowserBridgeError(
        'Too many concurrent browser commands are in flight.',
        'BROWSER_COMMAND_FAILED',
        { wireCode: 'resource_exhausted' },
      ))
    }

    const commandId = this.nextCommandId++
    return new Promise<unknown>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.pendingCommands.delete(commandId)
      }
      const onAbort = (): void => {
        cleanup()
        if (this.isChannelActive(channelEpoch)) {
          this.sendFrame(channel.connection.socket, {
            type: 'cancel',
            channel_epoch: channelEpoch,
            command_id: commandId,
          })
        }
        reject(abortError(signal.reason))
      }
      const timer = setTimeout(() => {
        cleanup()
        if (this.isChannelActive(channelEpoch)) {
          this.sendFrame(channel.connection.socket, {
            type: 'cancel',
            channel_epoch: channelEpoch,
            command_id: commandId,
          })
        }
        reject(new BrowserBridgeError(
          `Browser command "${method}" timed out after ${String(timeoutMs)}ms.`,
          'BROWSER_COMMAND_TIMEOUT',
          { wireCode: 'deadline_exceeded' },
        ))
      }, timeoutMs)
      timer.unref?.()

      signal.addEventListener('abort', onAbort, { once: true })
      this.pendingCommands.set(commandId, {
        channelEpoch,
        resolve: (value) => {
          cleanup()
          resolve(value)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
        cleanup,
      })

      try {
        this.sendFrame(channel.connection.socket, {
          type: 'command',
          command_id: commandId,
          channel_epoch: channelEpoch,
          method,
          params,
        })
      } catch (error) {
        cleanup()
        reject(new BrowserBridgeError(
          `Failed to send browser command "${method}": ${error instanceof Error ? error.message : String(error)}`,
          'BROWSER_EXTENSION_DISCONNECTED',
          { cause: error },
        ))
      }
    })
  }

  /**
   * Close a session channel, cancel in-flight commands, and wait briefly for cleanup ack.
   * @param channelEpoch - channel epoch to tear down.
   */
  async closeChannel(channelEpoch: string): Promise<void> {
    const channel = this.channels.get(channelEpoch)
    if (channel === undefined || channel.closed) return
    channel.closed = true
    clearInterval(channel.renewTimer)
    this.channels.delete(channelEpoch)

    this.rejectChannelCommands(
      channelEpoch,
      new BrowserBridgeError('Browser session channel closed.', 'BROWSER_EXTENSION_DISCONNECTED'),
    )

    if (this.connection !== channel.connection || channel.connection.socket.readyState !== WebSocket.OPEN) {
      return
    }

    const ackPromise = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.closeAcks.delete(channelEpoch)
        resolve()
      }, this.closeAckGraceMs)
      timer.unref?.()
      this.closeAcks.set(channelEpoch, () => {
        clearTimeout(timer)
        this.closeAcks.delete(channelEpoch)
        resolve()
      })
    })
    this.sendFrame(channel.connection.socket, {
      type: 'channel_close',
      channel_epoch: channelEpoch,
    })
    await ackPromise
  }

  /**
   * Disconnect all active and handshaking extension sockets (e.g., on token rotation).
   * @param code - WebSocket close code.
   * @param reason - WebSocket close reason.
   */
  disconnectAll(code = 4001, reason = 'disconnected'): void {
    for (const pending of [...this.pendingSockets]) {
      pending.close(code, reason)
    }
    this.pendingSockets.clear()
    if (this.connection !== undefined) {
      const current = this.connection
      this.detachConnection(current, `Browser extension disconnected (${reason}).`)
      current.socket.close(code, reason)
    }
  }

  /** Close every active socket and shut down the underlying WebSocketServer. */
  async close(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.disconnectAll(1001, 'host_shutdown')
    await new Promise<void>((resolve) => {
      this.wss.close(() => { resolve() })
    })
  }

  private requireConnection(): ActiveConnection {
    if (this.disposed || this.connection === undefined || this.connection.socket.readyState !== WebSocket.OPEN) {
      throw new BrowserBridgeError(
        'Prism Browser extension is not connected. Load the extension in Chrome/Edge and paste the pairing URL from Settings -> Browser extension.',
        'BROWSER_EXTENSION_NOT_CONNECTED',
      )
    }
    return this.connection
  }

  private attachSocket(socket: WebSocket, pairing?: { readonly pairingUrl: string }): void {
    this.pendingSockets.add(socket)
    let activeConnection: ActiveConnection | undefined

    const handshakeTimer = setTimeout(() => {
      if (activeConnection === undefined && socket.readyState === WebSocket.OPEN) {
        socket.close(4002, 'handshake_timeout')
      }
    }, this.handshakeTimeoutMs)
    handshakeTimer.unref?.()

    const onClose = (): void => {
      clearTimeout(handshakeTimer)
      this.pendingSockets.delete(socket)
      if (activeConnection !== undefined && this.connection === activeConnection) {
        this.detachConnection(activeConnection, 'Prism Browser extension disconnected.')
      }
    }

    socket.on('error', (error: Error) => {
      this.options.onWarn?.('prism-browser: extension socket error', error)
    })
    socket.once('close', onClose)
    socket.on('message', (data: RawData) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawDataToString(data))
      } catch (error) {
        void error // Malformed JSON closes the socket with protocol error.
        socket.close(4002, 'invalid_json')
        return
      }
      if (!isRecord(parsed)) {
        socket.close(4002, 'invalid_frame')
        return
      }
      if (activeConnection === undefined) {
        if (this.disposed) {
          socket.close(1001, 'host_shutdown')
          return
        }
        const hello = parseHello(parsed)
        if (hello === undefined) {
          socket.close(4002, 'invalid_hello')
          return
        }
        clearTimeout(handshakeTimer)
        this.pendingSockets.delete(socket)
        const previous = this.connection
        const next: ActiveConnection = {
          socket,
          providerEpoch: randomUUID(),
          extensionId: hello.extension_id,
          extensionVersion: hello.extension_version,
          browserFamily: hello.browser_family,
          browserName: hello.browser_name,
          connectedAt: new Date().toISOString(),
          controlledTabs: 0,
        }
        if (previous !== undefined) {
          this.detachConnection(previous, 'Prism Browser extension reconnected on a new socket.')
          previous.socket.close(4000, 'replaced')
        }
        activeConnection = next
        this.connection = next
        this.sendFrame(socket, {
          type: 'provider_hello_ack',
          protocol: BROWSER_PROTOCOL_VERSION,
          provider_epoch: next.providerEpoch,
          lease_ttl_ms: Math.min(BROWSER_LIMITS.maxLeaseTtlMs, Math.max(3_000, this.options.leaseTtlMs)),
        })
        // Code-paired sockets receive the durable pairing URL in-band so the
        // extension can persist it and reconnect with the full token later.
        if (pairing !== undefined) {
          this.sendFrame(socket, {
            type: 'pairing_issued',
            pairing_url: pairing.pairingUrl,
          })
        }
        return
      }
      if (this.connection !== activeConnection) return
      this.handleMessage(parsed)
    })
  }

  private handleMessage(message: Record<string, unknown>): void {
    const type = message['type']
    if (typeof type !== 'string') return
    switch (type) {
      case 'provider_result': {
        const commandId = message['command_id']
        if (typeof commandId !== 'number') return
        const pending = this.pendingCommands.get(commandId)
        if (pending === undefined) return
        if (message['ok'] === true) {
          pending.resolve(message['result'])
        } else {
          const err = parseWireError(message['error'])
          pending.reject(new BrowserBridgeError(
            `${err.code}: ${err.message}`,
            'BROWSER_COMMAND_FAILED',
            { wireCode: err.code },
          ))
        }
        return
      }
      case 'channel_closed': {
        const channelEpoch = message['channel_epoch']
        if (typeof channelEpoch !== 'string') return
        const reason = typeof message['reason'] === 'string' ? message['reason'] : 'closed'
        const channel = this.channels.get(channelEpoch)
        if (channel !== undefined) {
          channel.closed = true
          clearInterval(channel.renewTimer)
          this.channels.delete(channelEpoch)
          this.rejectChannelCommands(
            channelEpoch,
            new BrowserBridgeError(
              `Browser session channel closed by extension (${reason}).`,
              'BROWSER_EXTENSION_DISCONNECTED',
            ),
          )
        }
        return
      }
      case 'channel_close_ack': {
        const channelEpoch = message['channel_epoch']
        if (typeof channelEpoch !== 'string') return
        const resolveAck = this.closeAcks.get(channelEpoch)
        if (resolveAck !== undefined) {
          resolveAck({
            released_leases: typeof message['released_leases'] === 'number' ? message['released_leases'] : 0,
            cleared_observations: typeof message['cleared_observations'] === 'number' ? message['cleared_observations'] : 0,
            aborted_commands: typeof message['aborted_commands'] === 'number' ? message['aborted_commands'] : 0,
          })
        }
        return
      }
      case 'tabs_state': {
        const count = message['controlled_tabs']
        if (typeof count === 'number' && Number.isInteger(count) && count >= 0 && this.connection !== undefined) {
          this.connection.controlledTabs = count
        }
        return
      }
      case 'pong':
      case 'provider_hello':
        return
    }
  }

  private detachConnection(target: ActiveConnection, message: string): void {
    if (this.connection === target) {
      this.connection = undefined
    }
    for (const [epoch, channel] of [...this.channels]) {
      if (channel.connection !== target) continue
      channel.closed = true
      clearInterval(channel.renewTimer)
      this.channels.delete(epoch)
      this.rejectChannelCommands(epoch, new BrowserBridgeError(message, 'BROWSER_EXTENSION_DISCONNECTED'))
    }
    for (const [epoch, resolveAck] of [...this.closeAcks]) {
      resolveAck({ released_leases: 0, cleared_observations: 0, aborted_commands: 0 })
      this.closeAcks.delete(epoch)
    }
  }

  private rejectChannelCommands(channelEpoch: string, error: Error): void {
    for (const pending of [...this.pendingCommands.values()]) {
      if (pending.channelEpoch === channelEpoch) {
        pending.reject(error)
      }
    }
  }

  private sendFrame(socket: WebSocket, frame: HostToExtensionMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify(frame))
  }
}

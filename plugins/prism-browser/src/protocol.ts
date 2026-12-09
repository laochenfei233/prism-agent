/**
 * Wire protocol shared by the Prism Host WebSocket bridge and the Chrome MV3 extension.
 * Contains zero Node-only imports so both runtimes share exact constants, error codes,
 * and boundary validation.
 * @module @prism/prism-browser/protocol
 */

export const BROWSER_PROTOCOL_VERSION = 1

export const BROWSER_LIMITS = Object.freeze({
  frameBytes: 16 * 1024 * 1024,
  screenshotBytes: 10 * 1024 * 1024,
  screenshotDimension: 16384,
  maxScreenshotOutputDimension: 2000,
  dragPoints: 256,
  textCharacters: 1_000_000,
  keySequence: 8,
  domSnapshotCharacters: 20_000,
  domSnapshotElements: 200,
  maxInflightCommands: 128,
  defaultLeaseTtlMs: 30_000,
  maxLeaseTtlMs: 60_000,
})

/** Closed set of wire error codes returned by the extension or bridge. */
export type BrowserProviderErrorCode =
  | 'invalid_params'
  | 'url_not_allowed'
  | 'claim_required'
  | 'tab_not_found'
  | 'tab_not_owned'
  | 'stale_tab'
  | 'unavailable'
  | 'deadline_exceeded'
  | 'cancelled'
  | 'unsupported_method'
  | 'resource_exhausted'
  | 'internal'

/** Structured error payload transmitted across the WebSocket protocol. */
export interface BrowserProviderErrorValue {
  readonly code: BrowserProviderErrorCode
  readonly message: string
  readonly retryable: boolean
  readonly outcome: 'not_started' | 'applied' | 'unknown'
}

/** Error class used across extension drivers and host bridge boundaries. */
export class BrowserProviderError extends Error {
  readonly value: BrowserProviderErrorValue

  constructor(value: BrowserProviderErrorValue) {
    super(value.message)
    this.value = value
    this.name = 'BrowserProviderError'
  }
}

/**
 * Construct a structured {@link BrowserProviderError}.
 * @param code - closed wire error code.
 * @param message - human- and model-readable reason.
 * @param outcome - side-effect state at failure time.
 * @param retryable - whether repeating the operation may succeed.
 * @returns the structured error instance.
 */
export function browserProviderError(
  code: BrowserProviderErrorCode,
  message: string,
  outcome: BrowserProviderErrorValue['outcome'] = 'not_started',
  retryable = false,
): BrowserProviderError {
  return new BrowserProviderError({ code, message, retryable, outcome })
}

/**
 * Normalize an arbitrary thrown value to a wire {@link BrowserProviderErrorValue}.
 * @param error - thrown value from command execution.
 * @returns structured wire error payload.
 */
export function errorValue(error: unknown): BrowserProviderErrorValue {
  if (error instanceof BrowserProviderError) return error.value
  if (error instanceof DOMException && error.name === 'AbortError') {
    return { code: 'cancelled', message: 'Browser command was cancelled', retryable: false, outcome: 'unknown' }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return { code: 'cancelled', message: error.message || 'Browser command was cancelled', retryable: false, outcome: 'unknown' }
  }
  return {
    code: 'internal',
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
    outcome: 'unknown',
  }
}

/** Narrow a value to a non-array plain object record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate that a wire parameter value is an object with no unexpected keys.
 * @param value - incoming raw parameter payload.
 * @param label - field label used in diagnostics.
 * @param allowed - optional whitelist of allowed property names.
 * @returns validated record.
 */
export function exactRecord(
  value: unknown,
  label: string,
  allowed?: readonly string[],
): Record<string, unknown> {
  if (!isRecord(value)) {
    throw browserProviderError('invalid_params', `${label} must be an object`)
  }
  if (allowed !== undefined) {
    const names = new Set(allowed)
    for (const key of Object.keys(value)) {
      if (!names.has(key)) {
        throw browserProviderError('invalid_params', `${label} contains unknown field ${key}`)
      }
    }
  }
  return value
}

/**
 * Parse and validate a non-negative integer browser tab ID.
 * @param value - raw tab ID (number or base-10 digit string).
 * @returns safe non-negative integer tab ID.
 */
export function providerTabId(value: unknown): number {
  const numeric = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value
  if (typeof numeric !== 'number' || !Number.isSafeInteger(numeric) || numeric < 0) {
    throw browserProviderError('invalid_params', 'tabId must be a valid non-negative integer tab reference')
  }
  return numeric
}

/**
 * Validate an absolute HTTP(S) navigation URL.
 * @param value - candidate URL string.
 * @returns normalized absolute HTTP(S) href.
 */
export function navigationUrl(value: unknown): string {
  if (typeof value !== 'string') {
    throw browserProviderError('invalid_params', 'url must be a string')
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch (error) {
    void error // Invalid URL syntax is mapped to invalid_params below.
    throw browserProviderError('invalid_params', 'url must be an absolute URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw browserProviderError('url_not_allowed', 'only HTTP(S) pages can be controlled')
  }
  return parsed.href
}

/**
 * Extract the origin of an HTTP(S) URL, or `undefined` for non-HTTP(S) URLs.
 * @param value - candidate URL string.
 * @returns origin string or undefined.
 */
export function originOf(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined
  } catch (error) {
    void error // Unparseable URLs are treated as non-HTTP(S) and ignored.
    return undefined
  }
}

/** Reported tab metadata for owned tabs. */
export interface ReportedTab {
  readonly id: string
  readonly generation: number
  readonly url: string
  readonly title: string
  readonly selected: boolean
  readonly windowFocused: boolean
}

/** Claimable user tab metadata returned by `user.openTabs` (origin only, never path/query). */
export interface ObservedUserTab {
  readonly id: string
  readonly generation: number
  readonly origin: string
  readonly title: string
  readonly selected: boolean
  readonly windowFocused: boolean
}

/** Screenshot payload returned by `tab.screenshot`. */
export interface ScreenshotResult {
  readonly data: string
  readonly mimeType: 'image/jpeg' | 'image/png'
  readonly width: number
  readonly height: number
}

/** Finalize result listing closed agent-created tab IDs and released user tab IDs. */
export interface FinalizeResult {
  readonly closed: readonly string[]
  readonly released: readonly string[]
}

/** Channel cleanup summary returned in `channel_close_ack`. */
export interface ChannelCleanupSummary {
  readonly released_leases: number
  readonly cleared_observations: number
  readonly aborted_commands: number
}

// ── Extension -> Host frames ────────────────────────────────────────────────

export interface ProviderHelloMessage {
  readonly type: 'provider_hello'
  readonly protocol: number
  readonly extension_id: string
  readonly extension_version: string
  readonly browser_family: string
  readonly browser_name: string
}

export interface ProviderResultOkMessage {
  readonly type: 'provider_result'
  readonly command_id: number
  readonly ok: true
  readonly result: unknown
}

export interface ProviderResultErrMessage {
  readonly type: 'provider_result'
  readonly command_id: number
  readonly ok: false
  readonly error: BrowserProviderErrorValue
}

export interface ChannelClosedMessage {
  readonly type: 'channel_closed'
  readonly channel_epoch: string
  readonly reason: string
}

export interface ChannelCloseAckMessage extends ChannelCleanupSummary {
  readonly type: 'channel_close_ack'
  readonly channel_epoch: string
}

export interface TabsStateMessage {
  readonly type: 'tabs_state'
  readonly controlled_tabs: number
}

export interface PongMessage {
  readonly type: 'pong'
}

export type ExtensionToHostMessage =
  | ProviderHelloMessage
  | ProviderResultOkMessage
  | ProviderResultErrMessage
  | ChannelClosedMessage
  | ChannelCloseAckMessage
  | TabsStateMessage
  | PongMessage

// ── Host -> Extension frames ────────────────────────────────────────────────

export interface ProviderHelloAckMessage {
  readonly type: 'provider_hello_ack'
  readonly protocol: number
  readonly provider_epoch: string
  readonly lease_ttl_ms: number
}

export interface ChannelOpenMessage {
  readonly type: 'channel_open'
  readonly channel_epoch: string
  readonly session_id: string
  readonly lease_ttl_ms: number
}

export interface ChannelRenewMessage {
  readonly type: 'channel_renew'
  readonly channel_epoch: string
  readonly lease_deadline_ms: number
}

export interface ChannelCloseMessage {
  readonly type: 'channel_close'
  readonly channel_epoch: string
}

export interface CommandMessage {
  readonly type: 'command'
  readonly command_id: number
  readonly channel_epoch: string
  readonly method: string
  readonly params: Record<string, unknown>
}

export interface CancelMessage {
  readonly type: 'cancel'
  readonly channel_epoch: string
  readonly command_id: number
}

export interface PingMessage {
  readonly type: 'ping'
}

/** Sent to a socket that paired with a one-time code: carries the durable pairing URL to persist. */
export interface PairingIssuedMessage {
  readonly type: 'pairing_issued'
  readonly pairing_url: string
}

export type HostToExtensionMessage =
  | ProviderHelloAckMessage
  | ChannelOpenMessage
  | ChannelRenewMessage
  | ChannelCloseMessage
  | CommandMessage
  | CancelMessage
  | PingMessage
  | PairingIssuedMessage

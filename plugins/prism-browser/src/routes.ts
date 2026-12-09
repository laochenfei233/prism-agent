/**
 * Shared route paths and wire views for `@prism/prism-browser`.
 * Kept free of Node imports so both Host and Web Client bundles share them.
 * @module @prism/prism-browser/routes
 */

/** Loopback WebSocket upgrade endpoint dialed by the Chrome MV3 extension. */
export const BROWSER_WS_PATH = '/prism-browser/ws'

/** Authenticated owner route returning extension connection status and pairing info. */
export const BROWSER_STATUS_PATH = '/api/prism-browser/status'

/** Authenticated owner route rotating the pairing token and closing active sockets. */
export const BROWSER_ROTATE_TOKEN_PATH = '/api/prism-browser/rotate-token'

/** Authenticated owner route issuing the one-time quick-connect pairing code. */
export const BROWSER_PAIRING_CODE_PATH = '/api/prism-browser/pairing-code'

/** Anonymous loopback route the extension popup probes for zero-input pairing. */
export const BROWSER_DISCOVER_PATH = '/prism-browser/discover'

/** Authenticated owner route opening/refreshing the discovery window. */
export const BROWSER_DISCOVERY_OPEN_PATH = '/api/prism-browser/discovery/open'

/** Authenticated owner route serving an installed browser's real icon PNG. */
export const BROWSER_ICON_PATH = '/prism-browser/icon'

/** Authenticated owner route enabling/disabling the browser tools for new model steps. */
export const BROWSER_TOGGLE_PATH = '/api/prism-browser/toggle'

/** Authenticated owner route opening one installed browser's extensions page. */
export const BROWSER_OPEN_PAGE_PATH = '/api/prism-browser/open-extensions-page'

/** Authenticated owner route opening the packaged extension folder in the file manager. */
export const BROWSER_OPEN_FOLDER_PATH = '/api/prism-browser/open-extension-folder'

/** Metadata for one connected browser extension instance. */
export interface ConnectedBrowserView {
  readonly extensionId: string
  readonly extensionVersion: string
  readonly browserFamily: string
  readonly browserName: string
  readonly connectedAt: string
  readonly activeSessions: number
  readonly controlledTabs: number
}

/** One catalog Chromium browser's install state for the Settings install rows. */
export interface BrowserInstallView {
  readonly id: string
  readonly name: string
  readonly installed: boolean
  readonly extensionsUrl: string
  readonly color: string
}

/** One issued quick-connect pairing code as the Settings card displays it. */
export interface PairingCodeView {
  readonly code: string
  readonly expiresAt: number
  readonly remainingUses: number
}

/** Response body of `GET /api/prism-browser/status` and `POST /api/prism-browser/rotate-token`. */
export interface BrowserExtensionStatus {
  readonly connected: boolean
  readonly browser: ConnectedBrowserView | null
  readonly pairingUrl: string | null
  readonly tokenFingerprint: string
  readonly extensionPath: string
  /** Whether the 11 `browser_*` tools are enabled for new model steps. */
  readonly toolsEnabled: boolean
  /** Known Chromium browsers on this machine, in Settings display order. */
  readonly browsers: readonly BrowserInstallView[]
  /** The live quick-connect code, or null when none is active. */
  readonly pairingCode: PairingCodeView | null
  /** The open auto-pairing discovery window, or null when closed. */
  readonly discovery: { readonly expiresAt: number } | null
}

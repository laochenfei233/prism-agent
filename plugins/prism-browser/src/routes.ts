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

/** Response body of `GET /api/prism-browser/status` and `POST /api/prism-browser/rotate-token`. */
export interface BrowserExtensionStatus {
  readonly connected: boolean
  readonly browser: ConnectedBrowserView | null
  readonly pairingUrl: string | null
  readonly tokenFingerprint: string
  readonly extensionPath: string
}

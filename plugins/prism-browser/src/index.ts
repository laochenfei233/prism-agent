/**
 * Host entry for `@prism/prism-browser`: WebSocket extension bridge, pairing
 * token store, 11 native `browser_*` tools, system-prompt guidance, and
 * owner-authenticated Settings status/rotation routes.
 *
 * @module @prism/prism-browser
 */

import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/types'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-browser-use'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { BrowserExtensionBridge } from './bridge.ts'
import { DiscoveryWindowStore } from './discovery.ts'
import { readBrowserIconPng } from './icons.ts'
import { BROWSER_LIMITS, isRecord } from './protocol.ts'
import { PairingCodeStore, type PairingCodeView } from './pairing-code.ts'
import {
  BROWSER_DISCOVER_PATH,
  BROWSER_DISCOVERY_OPEN_PATH,
  BROWSER_ICON_PATH,
  BROWSER_OPEN_FOLDER_PATH,
  BROWSER_OPEN_PAGE_PATH,
  BROWSER_PAIRING_CODE_PATH,
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  BROWSER_TOGGLE_PATH,
  BROWSER_WS_PATH,
  type BrowserExtensionStatus,
} from './routes.ts'
import { detectInstalledBrowsers, openExtensionFolder, openExtensionsPage } from './platform-browsers.ts'
import { BrowserPrefsStore } from './prefs.ts'
import { SessionBrowserHub } from './sessions.ts'
import { authorizeBridgeUpgrade, isLoopbackHostHeader, PairingTokenStore } from './token.ts'
import { BROWSER_GUIDANCE, createBrowserTools } from './tools.ts'

export { BrowserBridgeError, BrowserExtensionBridge } from './bridge.ts'
export type { BrowserBridgeErrorCode, BridgeOptions } from './bridge.ts'
export {
  BROWSER_LIMITS,
  BROWSER_PROTOCOL_VERSION,
  BrowserProviderError,
  browserProviderError,
  errorValue,
  navigationUrl,
  originOf,
  providerTabId,
} from './protocol.ts'
export {
  BROWSER_DISCOVER_PATH,
  BROWSER_DISCOVERY_OPEN_PATH,
  BROWSER_ICON_PATH,
  BROWSER_OPEN_FOLDER_PATH,
  BROWSER_OPEN_PAGE_PATH,
  BROWSER_PAIRING_CODE_PATH,
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  BROWSER_TOGGLE_PATH,
  BROWSER_WS_PATH,
  type BrowserExtensionStatus,
  type BrowserInstallView,
  type ConnectedBrowserView,
  type PairingCodeView,
} from './routes.ts'
export { DiscoveryWindowStore, DISCOVERY_WINDOW_TTL_MS } from './discovery.ts'
export { readBrowserIconPng } from './icons.ts'
export { normalizeCode, PairingCodeStore } from './pairing-code.ts'
export { detectInstalledBrowsers, openExtensionFolder, openExtensionsPage } from './platform-browsers.ts'
export { BrowserPrefsStore } from './prefs.ts'
export { SessionBrowserHub } from './sessions.ts'
export {
  authorizeBridgeUpgrade,
  isAllowedExtensionOrigin,
  isLoopbackHostHeader,
  PairingTokenStore,
} from './token.ts'
export { BROWSER_GUIDANCE, createBrowserTools } from './tools.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    prismBrowser: PrismBrowserService
    dshHomePath?: (...segments: string[]) => string
  }
}

/** Cordis plugin identity, matching `cordis.patch.yml`. */
export const name = 'prism-browser'

/** Core services required by the browser tools and guidance. */
export const inject = ['tools', 'systemPrompt', 'agents'] as const

/** Deployment-configurable pairing, lease, and command timeout settings. */
export interface Config {
  /** Absolute path to the persisted pairing token file (`0600`). */
  readonly tokenFile?: string
  /** Extension session channel lease TTL in milliseconds (3000-60000). */
  readonly leaseTtlMs?: number
  /** Per-command response deadline in milliseconds. */
  readonly commandTimeoutMs?: number
}

interface ResolvedConfig {
  readonly tokenFile: string
  readonly leaseTtlMs: number
  readonly commandTimeoutMs: number
  readonly extensionPath: string
}

/** Validate plugin configuration from `cordis.patch.yml`. */
export const Config: Schema<Config> = Schema.object({
  tokenFile: Schema.string(),
  leaseTtlMs: Schema.number().min(3_000).max(BROWSER_LIMITS.maxLeaseTtlMs).default(BROWSER_LIMITS.defaultLeaseTtlMs),
  commandTimeoutMs: Schema.number().min(1_000).max(300_000).default(30_000),
})

/** Explicit configuration resolution step (no hidden defaults inside runtime methods). */
function resolveConfig(ctx: Context, raw: Config): ResolvedConfig {
  const validated = Config(raw)
  const homePath = ctx.get('dshHomePath')
  const defaultTokenFile = typeof homePath === 'function'
    ? homePath('prism-browser', 'token')
    : join(process.env['DSH_HOME'] || join(homedir(), '.prism'), 'prism-browser', 'token')
  const moduleDir = dirname(fileURLToPath(import.meta.url))
  // Works from both `src/index.ts` and built `lib/index.js`: both sit one level below package root.
  const extensionPath = resolve(moduleDir, '..', 'extension')
  return {
    tokenFile: validated.tokenFile && validated.tokenFile.trim().length > 0 ? validated.tokenFile : defaultTokenFile,
    leaseTtlMs: validated.leaseTtlMs ?? BROWSER_LIMITS.defaultLeaseTtlMs,
    commandTimeoutMs: validated.commandTimeoutMs ?? 30_000,
    extensionPath,
  }
}

/** Build the loopback `ws(s)://...` pairing URL when WebServer is listening. */
function buildPairingUrl(ctx: Context, token: string): string | null {
  const webServer = ctx.get('webServer')
  if (webServer === undefined) return null
  try {
    const base = new URL(webServer.getOrigin())
    const wsProtocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = base.hostname === '0.0.0.0' || base.hostname === '::' || base.hostname === '[::]'
      ? '127.0.0.1'
      : base.hostname
    const portPart = base.port ? `:${base.port}` : ''
    return `${wsProtocol}//${host}${portPart}${BROWSER_WS_PATH}?token=${encodeURIComponent(token)}`
  } catch (error) {
    void error // WebServer has not bound a port yet.
    return null
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Runtime service exposing connection status, token rotation, install assist,
 * and the live tools toggle.
 */
export class PrismBrowserService extends Service {
  private surfaceDisposer: (() => void) | undefined
  private readonly pairingCodes: PairingCodeStore
  private readonly discovery = new DiscoveryWindowStore()

  constructor(
    ctx: Context,
    readonly bridge: BrowserExtensionBridge,
    readonly tokens: PairingTokenStore,
    readonly hub: SessionBrowserHub,
    private readonly prefs: BrowserPrefsStore,
    private readonly extensionPath: string,
  ) {
    super(ctx, 'prismBrowser')
    // Quick-connect codes live 10 minutes and survive up to three pairings
    // (Chrome + Edge on one machine), never persisted.
    this.pairingCodes = new PairingCodeStore({ ttlMs: 10 * 60_000, maxUses: 3 })
  }

  /** Register or remove the 11 `browser_*` tools and their guidance for new model steps. */
  setToolsEnabled(enabled: boolean): void {
    if (enabled && this.surfaceDisposer === undefined) {
      const toolDisposers = createBrowserTools(this.ctx, this.hub).map(tool => this.ctx.tools.register(tool))
      const guidanceDisposer = this.ctx.systemPrompt.section({
        name: 'prism-browser',
        text: BROWSER_GUIDANCE,
        order: this.ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
        retirement: 'The instructions for prism-browser no longer apply.',
      })
      this.surfaceDisposer = () => {
        for (const dispose of toolDisposers) dispose()
        guidanceDisposer()
      }
      return
    }
    if (!enabled && this.surfaceDisposer !== undefined) {
      const dispose = this.surfaceDisposer
      this.surfaceDisposer = undefined
      dispose()
    }
  }

  /** Whether the browser tools are enabled for new model steps. */
  get toolsEnabled(): boolean {
    return this.prefs.enabled && this.surfaceDisposer !== undefined
  }

  /** Issue (or re-issue) the one-time quick-connect pairing code. */
  issuePairingCode(): PairingCodeView {
    return this.pairingCodes.issue()
  }

  /**
   * Resolve the durable pairing URL for a socket that presented the pairing
   * code, consuming one use.
   * @param code - raw code query parameter from the upgrade request.
   * @returns the pairing URL when the code is valid, else undefined.
   */
  resolvePairingCode(code: string | undefined): string | null {
    if (code === undefined || !this.pairingCodes.isValid(code)) return null
    this.pairingCodes.consume(code)
    return buildPairingUrl(this.ctx, this.tokens.token)
  }

  /** Whether a typed code is the live pairing code (non-consuming). */
  isValidPairingCode(code: string | undefined): boolean {
    return this.pairingCodes.isValid(code)
  }

  /** Open (or refresh) the zero-input auto-pairing discovery window. */
  openDiscoveryWindow(): { readonly expiresAt: number } {
    return this.discovery.open()
  }

  /**
   * Serve the pairing offer to a loopback caller during an open window.
   * @param hostHeader - the caller's HTTP Host header (dns-rebinding defense).
   * @returns the pairing URL when loopback and the window is open, else null.
   */
  pairingOfferFor(hostHeader: string | undefined): string | null {
    if (!isLoopbackHostHeader(hostHeader) || !this.discovery.isOpen()) return null
    return buildPairingUrl(this.ctx, this.tokens.token)
  }

  /** Current connection status, pairing info, and install-assist views for the owner Settings UI. */
  status(): BrowserExtensionStatus {
    return {
      connected: this.bridge.connected,
      browser: this.bridge.browserView(),
      pairingUrl: buildPairingUrl(this.ctx, this.tokens.token),
      tokenFingerprint: this.tokens.fingerprint(),
      extensionPath: this.extensionPath,
      toolsEnabled: this.toolsEnabled,
      browsers: detectInstalledBrowsers(process.platform),
      pairingCode: this.pairingCodes.active() ?? null,
      discovery: this.discovery.view() ?? null,
    }
  }

  /** Rotate the pairing token on disk, drop existing extension sockets, close pairing offers, and return updated status. */
  async rotateToken(): Promise<BrowserExtensionStatus> {
    await this.tokens.rotate()
    this.bridge.disconnectAll(4001, 'token_rotated')
    this.discovery.close()
    return this.status()
  }
}

/**
 * Activate `@prism/prism-browser`: persist pairing token, register WebSocket upgrade
 * and Settings HTTP routes when WebServer/Connection are present, register 11 native
 * browser tools and guidance, and reserve the optional `browserUse` slot.
 * @param ctx - plugin context.
 * @param config - validated deployment configuration.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const spec = resolveConfig(ctx, config)
  const tokens = await PairingTokenStore.loadOrCreate(spec.tokenFile)
  const prefs = await BrowserPrefsStore.loadOrCreate(join(dirname(spec.tokenFile), 'prefs.json'))
  const bridge = new BrowserExtensionBridge({
    leaseTtlMs: spec.leaseTtlMs,
    commandTimeoutMs: spec.commandTimeoutMs,
    onWarn: (message, error) => { ctx.logger.warn(message, error) },
  })
  const hub = new SessionBrowserHub(ctx, bridge)
  const service = new PrismBrowserService(ctx, bridge, tokens, hub, prefs, spec.extensionPath)

  // Reserve the shared exclusive browser-use slot FIRST so Cordis LIFO disposal
  // stops tools and drains active sessions before releasing the provider slot.
  ctx.inject(['browserUse'], (browserCtx) => {
    browserCtx.effect(
      () => browserCtx.browserUse.register(brandString<BrowserUseProviderName>('prism-browser')),
      'prism-browser.browserUse',
    )
  })

  // Drain active sessions and close extension sockets after tools unregister.
  ctx.effect(() => async () => {
    await hub.dispose()
    await bridge.close()
  }, 'prism-browser.lifecycle')

  // Register the toggleable tool surface honoring the persisted preference; the
  // disposer reads the live handle so a mid-session toggle is torn down too.
  ctx.effect(() => {
    if (prefs.enabled) service.setToolsEnabled(true)
    return async () => {
      if (service.toolsEnabled) service.setToolsEnabled(false)
    }
  }, 'prism-browser.tools')

  // Mount the loopback WebSocket upgrade route with its dedicated Host/Origin/token fence.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.on('webserver/authorize', (request) => {
      if (request.transport !== 'upgrade' || request.url.pathname !== BROWSER_WS_PATH) {
        return undefined
      }
      return authorizeBridgeUpgrade(request, tokens, { isValid: code => service.isValidPairingCode(code ?? undefined) })
    }, { prepend: true }), 'prism-browser.ws-authorize')

    // Real browser icons: a raw webserver route (the /api fetch bridge is
    // text-only and would corrupt PNG bytes); anonymous is fine — the source
    // fence still applies and the payload is just a browser product icon.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: BROWSER_ICON_PATH,
      auth: 'anonymous',
      handler: (req, res) => {
        void (async (): Promise<void> => {
          const browser = new URL(req.url ?? '/', 'http://x').searchParams.get('browser') ?? ''
          const png = await readBrowserIconPng(process.platform, browser)
          if (png === undefined || req.method !== 'GET') {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
            return
          }
          res.writeHead(200, {
            'content-type': 'image/png',
            'cache-control': 'private, max-age=86400',
            'content-length': String(png.byteLength),
          })
          res.end(png)
        })().catch((error: unknown) => {
          ctx.logger.warn('prism-browser: icon route failed', error)
          if (!res.headersSent) res.writeHead(500).end()
          else res.destroy()
        })
      },
    }), 'prism-browser.icon-route')

    // Zero-input pairing: during a discovery window the extension popup probes
    // this anonymous route and claims the pairing offer. Loopback-only (Host
    // fence) and window-gated (the owner opened the Settings section), so the
    // offer is served only while the user is actively setting things up.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: BROWSER_DISCOVER_PATH,
      auth: 'anonymous',
      handler: (req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
          return
        }
        const offer = service.pairingOfferFor(req.headers.host)
        if (offer === null) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
          return
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ pairing_url: offer }))
      },
    }), 'prism-browser.discover-route')

    webCtx.effect(() => webCtx.webServer.registerUpgrade({
      path: BROWSER_WS_PATH,
      auth: 'anonymous',
      handler: (req, socket, head) => {
        // A quick-connect socket (code query, no token) is handed the durable
        // pairing URL in-band right after the handshake.
        const codeParam = new URL(req.url ?? '/', 'http://x').searchParams.get('code') ?? undefined
        const pairingUrl = codeParam !== undefined ? service.resolvePairingCode(codeParam) : null
        bridge.handleUpgrade(req, socket, head, pairingUrl !== null ? { pairingUrl } : undefined)
      },
    }), 'prism-browser.ws-upgrade')
  })

  // Mount authenticated owner HTTP routes for the Settings UI.
  ctx.inject(['connection', 'webServer'], (apiCtx) => {
    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () => Promise.resolve(jsonResponse(service.status())),
    }), 'prism-browser.http-status')

    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_ROTATE_TOKEN_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => jsonResponse(await service.rotateToken()),
    }), 'prism-browser.http-rotate')

    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_TOGGLE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body: unknown = await request.json().catch(() => undefined)
        const enabled = isRecord(body) ? body['enabled'] : undefined
        if (typeof enabled !== 'boolean') {
          return jsonResponse({ error: 'body must be {"enabled": boolean}' }, 400)
        }
        await prefs.setEnabled(enabled)
        service.setToolsEnabled(enabled)
        return jsonResponse(service.status())
      },
    }), 'prism-browser.http-toggle')

    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_OPEN_PAGE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body: unknown = await request.json().catch(() => undefined)
        const browserId = isRecord(body) ? body['browser'] : undefined
        if (typeof browserId !== 'string' || browserId.length === 0) {
          return jsonResponse({ error: 'body must be {"browser": string}' }, 400)
        }
        return jsonResponse(openExtensionsPage(process.platform, browserId))
      },
    }), 'prism-browser.http-open-page')

    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_PAIRING_CODE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: () => Promise.resolve(jsonResponse(service.issuePairingCode())),
    }), 'prism-browser.http-pairing-code')

    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_DISCOVERY_OPEN_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: () => {
        const window = service.openDiscoveryWindow()
        return Promise.resolve(jsonResponse({ ...service.status(), discovery: window }))
      },
    }), 'prism-browser.http-discovery-open')

    apiCtx.effect(() => apiCtx.connection.fetch.register({
      path: BROWSER_OPEN_FOLDER_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => jsonResponse(openExtensionFolder(process.platform, spec.extensionPath)),
    }), 'prism-browser.http-open-folder')
  })
}

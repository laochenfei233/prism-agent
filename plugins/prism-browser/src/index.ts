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
import { BROWSER_LIMITS } from './protocol.ts'
import {
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  BROWSER_WS_PATH,
  type BrowserExtensionStatus,
} from './routes.ts'
import { SessionBrowserHub } from './sessions.ts'
import { authorizeBridgeUpgrade, PairingTokenStore } from './token.ts'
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
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  BROWSER_WS_PATH,
  type BrowserExtensionStatus,
  type ConnectedBrowserView,
} from './routes.ts'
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
 * Runtime service exposing connection status, token rotation, and bridge access.
 */
export class PrismBrowserService extends Service {
  constructor(
    ctx: Context,
    readonly bridge: BrowserExtensionBridge,
    readonly tokens: PairingTokenStore,
    readonly hub: SessionBrowserHub,
    private readonly extensionPath: string,
  ) {
    super(ctx, 'prismBrowser')
  }

  /** Current connection status and pairing info for the owner Settings UI. */
  status(): BrowserExtensionStatus {
    return {
      connected: this.bridge.connected,
      browser: this.bridge.browserView(),
      pairingUrl: buildPairingUrl(this.ctx, this.tokens.token),
      tokenFingerprint: this.tokens.fingerprint(),
      extensionPath: this.extensionPath,
    }
  }

  /** Rotate the pairing token on disk, drop existing extension sockets, and return updated status. */
  async rotateToken(): Promise<BrowserExtensionStatus> {
    await this.tokens.rotate()
    this.bridge.disconnectAll(4001, 'token_rotated')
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
  const bridge = new BrowserExtensionBridge({
    leaseTtlMs: spec.leaseTtlMs,
    commandTimeoutMs: spec.commandTimeoutMs,
    onWarn: (message, error) => { ctx.logger.warn(message, error) },
  })
  const hub = new SessionBrowserHub(ctx, bridge)
  const service = new PrismBrowserService(ctx, bridge, tokens, hub, spec.extensionPath)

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

  // Register the 11 native browser tools and system-prompt guidance.
  const tools = createBrowserTools(ctx, hub)
  ctx.effect(() => {
    const disposers = tools.map(tool => ctx.tools.register(tool))
    return async () => {
      await Promise.all(disposers.map(dispose => dispose()))
    }
  }, 'prism-browser.tools')

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'prism-browser',
    text: BROWSER_GUIDANCE,
    order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
    retirement: 'The instructions for prism-browser no longer apply.',
  }), 'prism-browser.guidance')

  // Mount the loopback WebSocket upgrade route with its dedicated Host/Origin/token fence.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.on('webserver/authorize', (request) => {
      if (request.transport !== 'upgrade' || request.url.pathname !== BROWSER_WS_PATH) {
        return undefined
      }
      return authorizeBridgeUpgrade(request, tokens)
    }, { prepend: true }), 'prism-browser.ws-authorize')

    webCtx.effect(() => webCtx.webServer.registerUpgrade({
      path: BROWSER_WS_PATH,
      auth: 'anonymous',
      handler: (req, socket, head) => {
        bridge.handleUpgrade(req, socket, head)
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
  })
}

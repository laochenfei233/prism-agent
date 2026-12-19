/**
 * Host half of Prism Pocket: remote-access status, push/Bark delivery, PWA
 * assets, and the notification triggers. The browser half owns every visual
 * surface; this half contributes services and the authenticated JSON routes.
 *
 * All host integrations are read structurally (the plugin ships without
 * workspace type dependencies, mirroring `session-import`), so the Loader
 * resolves this row on any profile that provides the web surface.
 *
 * @module @prism/prism-pocket
 */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { join, resolve } from 'node:path'
import type { IncomingHttpHeaders } from 'node:http'
import { POCKET_LAN_BIND_PATH, POCKET_PAIRING_PATH, POCKET_PUSH_SUBSCRIBE_PATH, POCKET_PUSH_TEST_PATH, POCKET_QR_PATH, POCKET_REMOTE_PATH } from './routes.ts'
import { encryptPushPayload } from './push/encrypt.ts'
import { loadOrCreateVapidKeys, type VapidMaterial } from './push/keys.ts'
import { deliverBark, deliverWebPush } from './push/sender.ts'
import { installPocketTriggers, type PocketDeliverer } from './push/triggers.ts'
import { SubscriptionStore } from './push/store.ts'
import { detectTailscale } from './tailscale.ts'
import { detectCloudflared } from './tunnel.ts'
import { detectLanAddress } from './lan.ts'
import { applyLanBind } from './lan-bind.ts'
import { RemotePrefsStore, readRemotePrefs } from './remote-prefs.ts'
import { PairingRequests } from './pairing/requests.ts'
import { PAIRING_PAGE_PATH, registerPairingRoutes } from './pairing/routes.ts'
import type { PocketLoginTicket, PocketPhoneAccess, PocketPushPayload, PocketPushSubscriptionRecord, PocketRemoteStatus, PocketServerSurface } from './types.ts'
import { lanAccess, phoneAccess, probeVerdict, tunnelAccess } from './commands.ts'
import { registerPwaAssets, type WebServerLike } from './pwa.ts'
import { BotStore } from './bots/store.ts'
import { BotSupervisor } from './bots/supervisor.ts'
import { BotConversations, operatorAuthorized, readBotHostServices } from './bots/binding.ts'
import { BotOutbox, assistantImageRefsOf, assistantTextOf } from './bots/outbox.ts'
import { BotAskRelay } from './bots/asks.ts'
import { mediaFromFile } from './bots/media.ts'
import { installPersona } from './bots/persona.ts'
import { TurnProgressReporter } from './bots/progress.ts'
import { isPatrolTitle, patrolTitle, type PatrolLike, type PatrolTiming } from './bots/patrol.ts'
import { dedupKey, InboundDedup } from './bots/shared/dedup.ts'
import { connectorAccountsOf, trackConnectorStatus } from './bots/connectors.ts'
import { POCKET_BOTS_PATH, listView, readBotAction, registerBotCallbackRoutes, runBotAction, type BotRouteDeps } from './bots/routes.ts'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { BotChannelId, BotInbound, BotMedia } from './bots/types.ts'

export { POCKET_ICON_PATH, POCKET_LAN_BIND_PATH, POCKET_MANIFEST_PATH, POCKET_PUSH_SUBSCRIBE_PATH, POCKET_PUSH_TEST_PATH, POCKET_QR_PATH, POCKET_REMOTE_PATH, POCKET_SW_PATH } from './routes.ts'
export { isOriginTrusted, lanAccess, lanCommands, phoneAccess, phoneTarget, remoteCommands, tunnelAccess, tunnelCommands } from './remote-status.ts'
export { detectTailscale, parseTailscaleStatus } from './tailscale.ts'
export { detectCloudflared, versionOf } from './tunnel.ts'
export { detectLanAddress } from './lan.ts'
export { applyLanBind } from './lan-bind.ts'
export { RemotePrefsStore, readRemotePrefs, readTunnelUrl } from './remote-prefs.ts'
export { encryptPushPayload } from './push/encrypt.ts'
export { generateVapidKeys, loadOrCreateVapidKeys, vapidAuthorization } from './push/keys.ts'
export { deliverBark, deliverWebPush } from './push/sender.ts'
export { installPocketTriggers } from './push/triggers.ts'
export { SubscriptionStore } from './push/store.ts'
export type * from './types.ts'

/** Cordis plugin name, matching the `cordis.patch.yml` row id. */
export const name = 'pocket'

/** Host services this plugin needs (`webServer` is the carrier's service name; the session trio delivers bot chat). */
export const inject = ['connection', 'webServer', 'webStartup', 'dshHomePath', 'agents', 'sessions', 'sessionController']

/** Defaults of the long-turn progress report policy; the schema defaults to them. */
const PROGRESS_DEFAULTS = { startAfterMs: 90_000, intervalMs: 120_000 } as const

/** Pocket delivery policy. */
export interface Config {
  /** Deliver push notifications at all. @default true */
  readonly pushEnabled?: boolean
  /** Notify on cleanly completed turns, not just blocking asks and failures. @default true */
  readonly notifyTurnComplete?: boolean
  /** Bark push endpoint (device key included); POSTed on every notification. */
  readonly barkUrl?: string
  /**
   * Long-turn progress reports to the bound chat. `startAfterMs` is the
   * silence threshold, `intervalMs` the spacing once it passed.
   */
  readonly progressUpdates?: {
    readonly enabled?: boolean
    readonly startAfterMs?: number
    readonly intervalMs?: number
  }
}

/** Validate and default the delivery policy. */
export const Config: Schema<Config> = Schema.object({
  pushEnabled: Schema.boolean().default(true),
  notifyTurnComplete: Schema.boolean().default(true),
  barkUrl: Schema.string(),
  progressUpdates: Schema.object({
    enabled: Schema.boolean().default(true),
    startAfterMs: Schema.number().default(PROGRESS_DEFAULTS.startAfterMs),
    intervalMs: Schema.number().default(PROGRESS_DEFAULTS.intervalMs),
  }),
})

/** Structural view of the connection route carrier (mirrors `session-import`). */
interface ConnectionRoute {
  readonly fetch: {
    register(route: {
      readonly path: string
      readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
      readonly requestBody: 'buffered'
      readonly fetch: (request: Request) => Promise<Response>
    }): () => Promise<void>
  }
  /** The Host/Origin fence, without the login requirement the `/api` channel adds. */
  isTrustedRequest(request: { readonly headers: IncomingHttpHeaders }): boolean
}

/** Login-URL minting from the token plugin; absent when a profile replaces it. */
interface TokenLoginUrlsLike {
  /** Adds this process's reusable login token to an application URL. */
  authenticatedUrl(baseUrl: string): string
  /** Adds a single-use login token; the returned URL signs one browser in once. */
  mintOneTimeLoginUrl(baseUrl: string, ttlMs: number): string
}

/** Structural view of the startup-provided web surface values. */
interface WebStartupLike {
  readonly host?: string
  readonly additionalHosts?: readonly string[]
  readonly port?: number
  readonly publicUrl?: string
  readonly trustedHosts?: readonly string[]
}

/** Everything `apply` resolved once, shared by the routes and the deliverer. */
interface PocketRuntime {
  connection: ConnectionRoute
  /** Single-use and reusable login-URL minting; undefined without the token plugin. */
  loginUrls: TokenLoginUrlsLike | undefined
  webserver: WebServerLike
  webStartup: WebStartupLike
  material: Promise<VapidMaterial>
  store: SubscriptionStore
  prefs: RemotePrefsStore
  /** Pending phone-access tickets; process-local, cleared with the plugin. */
  requests: PairingRequests
  /** The clean phone address the last access resolution settled on; the pairing collect and the QR ticket mint their login URLs for it. */
  phoneTarget: string | undefined
  config: Required<Pick<Config, 'pushEnabled' | 'notifyTurnComplete'>> & Pick<Config, 'barkUrl'> & {
    progressUpdates: { readonly enabled: boolean; readonly startAfterMs: number; readonly intervalMs: number }
  }
}

/**
 * Register the pocket host surface.
 * @param ctx - host context carrying the web-surface services.
 * @param config - delivery policy.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolved = Config(config) as Required<Pick<Config, 'pushEnabled' | 'notifyTurnComplete'>> & Pick<Config, 'barkUrl'> & {
    progressUpdates?: { readonly enabled?: boolean; readonly startAfterMs?: number; readonly intervalMs?: number }
  }
  const progressUpdates = {
    enabled: resolved.progressUpdates?.enabled ?? true,
    startAfterMs: resolved.progressUpdates?.startAfterMs ?? PROGRESS_DEFAULTS.startAfterMs,
    intervalMs: resolved.progressUpdates?.intervalMs ?? PROGRESS_DEFAULTS.intervalMs,
  }
  // `ctx.get` reads without the inject requirement; the context proxy rejects
  // undeclared `Reflect.get` access since the cordis resync.
  const connection = ctx.get('connection') as ConnectionRoute
  const webserver = ctx.get('webServer') as WebServerLike
  const webStartup = ctx.get('webStartup') as WebStartupLike
  const loginUrls = ctx.get('connection.tokenLogin') as TokenLoginUrlsLike | undefined
  const runtime: PocketRuntime = {
    connection,
    loginUrls,
    webserver,
    webStartup,
    material: loadOrCreateVapidKeys(join(homeOf(ctx), 'pocket', 'keys.json')),
    store: new SubscriptionStore(join(homeOf(ctx), 'pocket', 'subscriptions.json')),
    prefs: new RemotePrefsStore(join(homeOf(ctx), 'pocket', 'remote.json')),
    requests: new PairingRequests(),
    phoneTarget: undefined,
    config: { ...resolved, progressUpdates },
  }

  ctx.effect(() => connection.fetch.register({
    path: POCKET_REMOTE_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async request => remoteResponse(request, runtime),
  }), 'pocket: remote status')

  ctx.effect(() => connection.fetch.register({
    path: POCKET_LAN_BIND_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => lanBindResponse(request, runtime),
  }), 'pocket: lan bind')

  ctx.effect(() => connection.fetch.register({
    path: POCKET_PAIRING_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => pairingDecisionResponse(request, runtime),
  }), 'pocket: pairing decision')

  ctx.effect(() => connection.fetch.register({
    path: POCKET_QR_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => qrResponse(request, runtime),
  }), 'pocket: qr login ticket')

  registerPairingRoutes(route => {
    ctx.effect(() => runtime.webserver.register(route), `pocket: ${route.path}`)
  }, {
    requests: runtime.requests,
    isTrusted: request => runtime.connection.isTrustedRequest(request),
    // The base comes from the resolved phone address, never from the requesting
    // browser: a caller-chosen base would let an approved request mint a token
    // for a host the owner never saw.
    issueUrl: () => runtime.phoneTarget === undefined || runtime.loginUrls === undefined
      ? undefined
      : runtime.loginUrls.mintOneTimeLoginUrl(runtime.phoneTarget, ONE_TIME_LOGIN_TTL_MS),
  })
  ctx.effect(() => () => { runtime.requests.clear() }, 'pocket: pairing tickets')

  ctx.effect(() => connection.fetch.register({
    path: POCKET_PUSH_SUBSCRIBE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => subscribeResponse(request, runtime),
  }), 'pocket: push subscribe')

  ctx.effect(() => connection.fetch.register({
    path: POCKET_PUSH_TEST_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => jsonResponse(await testDelivery(runtime), 200),
  }), 'pocket: push test')

  registerPwaAssets(ctx, webserver)
  installPocketTriggers(ctx, deliverer(ctx, runtime), {
    notifyTurnComplete: resolved.notifyTurnComplete,
  })
  installBots(ctx, runtime)
}

/** Everything the bots wiring needs, resolved once at apply time. */
function installBots(ctx: Context, runtime: PocketRuntime): void {
  const store = new BotStore(join(homeOf(ctx), 'pocket', 'bots.json'))
  installPersona(ctx, store)
  const supervisor = new BotSupervisor({
    onInbound: (channel, message) => { void deliverInbound(channel, message) },
    onStatus: () => { /* the status lives on the supervisor; the routes read it there. */ },
  })
  const send = async (channel: BotChannelId, chatId: string, text: string): Promise<void> => {
    const handle = supervisor.handle(channel)
    if (handle === undefined) throw new Error(`${channel} is not running`)
    await handle.send(chatId, text)
  }
  const warn = (detail: string): void => { ctx.logger.warn(`pocket bots: ${detail}`) }
  const patrol = patrolFacadeOf(ctx)
  const conversations = new BotConversations({
    store,
    ...readBotHostServices(ctx),
    ...(patrol !== undefined ? { patrol } : {}),
    hooks: {
      send: async (channel, chatId, text) => {
        try {
          await send(channel, chatId, text)
        } catch (cause: unknown) {
          warn(cause instanceof Error ? cause.message : String(cause))
        }
      },
      onBound: () => { /* the binding lives in the store; the routes read it there. */ },
    },
  })
  // The relay's sends are prompt deliveries inside a synchronous observer; a
  // platform failure must stay a log line, not an unhandled rejection (the
  // harness's fail-loud policy would exit the process).
  const relay = new BotAskRelay({
    targetOf: sessionId => conversations.targetOf(sessionId),
    authorized: (sessionId, channel, chatId, senderId) => {
      const bound = store.roleBySession(sessionId)
      return bound !== undefined && bound.channel === channel && operatorAuthorized(bound.role, chatId, senderId)
    },
    send: async (channel, chatId, text) => {
      try {
        await send(channel, chatId, text)
      } catch (cause: unknown) {
        warn(cause instanceof Error ? cause.message : String(cause))
      }
    },
  })
  const outbox = new BotOutbox({
    targetOf: sessionId => conversations.targetOf(sessionId),
    handleOf: channel => supervisor.handle(channel),
    warn,
  })
  // Long-turn progress reports ride the chat delivery; the latest activity
  // per open turn comes from the tool-call event stream below.
  const latestActivity = new Map<string, string>()
  const reporter = new TurnProgressReporter({
    targetOf: sessionId => conversations.targetOf(sessionId),
    send: async (channel, chatId, text) => {
      try {
        await send(channel, chatId, text)
      } catch (cause: unknown) {
        warn(cause instanceof Error ? cause.message : String(cause))
      }
    },
    latestActivityOf: sessionId => latestActivity.get(sessionId) ?? '',
  }, runtime.config.progressUpdates)

  // One replay filter for both entry paths (adapter hooks and callback routes).
  const dedup = new InboundDedup()

  const deliverInbound = async (channel: BotChannelId, message: BotInbound): Promise<void> => {
    try {
      // A channel with no running handle or with its switch off must not drive
      // the session: the persisted binding alone is not authority, because an
      // adapter whose start failed can outlive its handle and redeliver later.
      if (supervisor.handle(channel) === undefined || !store.enabled(channel)) return
      // An empty messageId skips dedup: the platform gave nothing to key on.
      if (message.messageId.length > 0 && !dedup.first(dedupKey(channel, message.chatId, message.messageId))) return
      const bound = store.roleByChat(channel, message.chatId)
      if (bound?.sessionId !== undefined && relay.consume(channel, message.chatId, bound.sessionId, message.senderId, message.text)) return
      await conversations.onInbound(channel, message)
    } catch (cause: unknown) {
      warn(cause instanceof Error ? cause.message : String(cause))
    }
  }

  // The connector channels' account status rides the bots list response; the
  // registry is optional (the web-app bundle's connector-account row).
  const accounts = connectorAccountsOf(ctx)
  const connectorStatus = accounts === undefined ? undefined : trackConnectorStatus(ctx, accounts)
  const routeDeps: BotRouteDeps = { store, supervisor, deliverInbound, warn, ...(patrol !== undefined ? { patrol } : {}), ...(connectorStatus !== undefined ? { connectorStatus } : {}) }
  ctx.effect(() => runtime.connection.fetch.register({
    path: POCKET_BOTS_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async request => botsResponse(request, routeDeps),
  }), 'pocket: bots routes')

  registerBotCallbackRoutes(ctx, runtime.webserver, routeDeps)

  // Replies ride the session event stream; only bound sessions relay. Text
  // chunks through the adapter; image refs and presented files upload as
  // media through `sendMedia`, degrading to a text notice without it. The
  // deliverables event reads structurally — the plugin ships without the
  // deliverables type dependency.
  const attachments = attachmentsOf(ctx)
  const deliverImages = async (sessionId: string, refs: readonly ImageAttachmentRef[]): Promise<void> => {
    if (attachments === undefined) return
    const media = (await Promise.all(refs.map(async ref => {
      // shortcut: the host path's hashed filename ships instead of the original upload name; swap for a ref-to-name lookup when one exists.
      const path = attachments.imageHostPath(ref)
      return path === undefined ? undefined : await mediaFromFile(path)
    }))).filter((item): item is BotMedia => item !== undefined)
    outbox.onAssistantMedia(sessionId, media)
  }
  const deliverPresented = async (sessionId: string, cwd: string | undefined, files: readonly unknown[]): Promise<void> => {
    const media: BotMedia[] = []
    const fallbacks: string[] = []
    await Promise.all(files.map(async file => {
      const record = typeof file === 'object' && file !== null ? (file as { path?: unknown; description?: unknown }) : undefined
      const path = typeof record?.path === 'string' && record.path.length > 0 ? record.path : undefined
      if (path === undefined) return
      const description = typeof record?.description === 'string' && record.description.length > 0 ? record.description : undefined
      const item = await mediaFromFile(resolve(cwd ?? '.', path), undefined, description)
      // Unreadable, empty, or over-cap files still tell the chat what did not arrive.
      if (item === undefined) fallbacks.push(`文件 · File: ${path.split(/[\\/]/u).pop() ?? path}`)
      else media.push(item)
    }))
    outbox.onAssistantMedia(sessionId, media)
    for (const line of fallbacks) outbox.onAssistantText(sessionId, line)
  }
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      reporter.turnStarted(session.id)
      return
    }
    if (event.type === 'turn/end') {
      reporter.turnEnded(session.id)
      latestActivity.delete(session.id)
      return
    }
    if (event.type === 'tool/call') {
      latestActivity.set(session.id, event.data.name)
      return
    }
    if (event.type === 'assistant/message') {
      outbox.onAssistantText(session.id, assistantTextOf(event.data.message))
      void deliverImages(session.id, assistantImageRefsOf(event.data.message))
      return
    }
    const widened = event as { type?: unknown; data?: unknown }
    if (widened.type !== 'deliverables/presented') return
    const files = (typeof widened.data === 'object' && widened.data !== null ? (widened.data as { files?: unknown }).files : undefined)
    void deliverPresented(session.id, cwdOf(session), Array.isArray(files) ? files : [])
  }), 'pocket: bot replies')

  // The ask relays observe the two answerer waterfalls and always delegate when not claiming.
  ctx.effect(() => ctx.on('approval/request', async (request, next) => {
    return await relay.handleApproval(request.agent.id, request.toolName, next)
  }), 'pocket: approval relay')
  ctx.effect(() => ctx.on('user-questions/request', async (request, next) => {
    return await relay.handleQuestion(request.agent?.id ?? '', request, next)
  }), 'pocket: question relay')

  // Enabled channels start once the plugin is live; failures are recorded on their state.
  void (async () => {
    for (const channel of store.enabledChannels()) {
      const config = store.config(channel)
      if (config !== undefined) await supervisor.start(channel, config)
    }
  })().catch((cause: unknown) => {
    warn(cause instanceof Error ? cause.message : String(cause))
  })

  ctx.effect(() => async () => {
    reporter.dispose()
    relay.dispose()
    await supervisor.dispose()
  }, 'pocket: bots disposal')
}

/** The attachment store's host-path lookup, read structurally; absent without the store. */
function attachmentsOf(ctx: Context): { imageHostPath(ref: ImageAttachmentRef): string | undefined } | undefined {
  const value: unknown = ctx.get('attachments')
  if (typeof value !== 'object' || value === null) return undefined
  const read = (value as { imageHostPath?: (ref: ImageAttachmentRef) => string | undefined }).imageHostPath
  return typeof read === 'function' ? { imageHostPath: ref => read(ref) } : undefined
}

/** The session's working directory, read structurally; empty when unrecorded. */
function cwdOf(session: unknown): string | undefined {
  const cwd = typeof session === 'object' && session !== null ? (session as { cwd?: unknown }).cwd : undefined
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
}

/**
 * The patrol scheduler over the host ScheduleService, read structurally;
 * absent when the host provides no schedule service.
 */
function patrolFacadeOf(ctx: Context): PatrolLike | undefined {
  const schedule = ctx.get('schedule') as {
    create(request: { title: string; prompt: string; timing: PatrolTiming; target?: { kind: 'session'; sessionId: string } }): Promise<{ id: string }>
    catalog(): Promise<readonly { id: string; title: string; target: { sessionId: string } }[]>
    edit(request: { id: string; action: 'delete' }): Promise<unknown>
  } | undefined
  if (schedule === undefined || typeof schedule.create !== 'function' || typeof schedule.catalog !== 'function' || typeof schedule.edit !== 'function') {
    return undefined
  }
  return {
    async createForSession(sessionId: string, prompt: string, timing: PatrolTiming) {
      const entry = await schedule.create({
        title: patrolTitle(prompt),
        prompt,
        timing,
        target: { kind: 'session', sessionId },
      })
      return { id: entry.id }
    },
    async listForSession(sessionId: string) {
      const entries = await schedule.catalog()
      return entries
        .filter(entry => isPatrolTitle(entry.title) && entry.target.sessionId === sessionId)
        .map(entry => ({ id: entry.id, title: entry.title }))
    },
    async remove(id: string) {
      await schedule.edit({ id, action: 'delete' })
    },
  }
}

/** Answer one authenticated bots request: GET lists, POST acts. */
async function botsResponse(request: Request, deps: BotRouteDeps): Promise<Response> {
  if (request.method === 'GET') return jsonResponse(listView(deps))
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400)
  }
  try {
    return jsonResponse(await runBotAction(readBotAction(body), deps))
  } catch (cause: unknown) {
    return jsonResponse({ error: cause instanceof Error ? cause.message : String(cause) }, 400)
  }
}

/**
 * Build the fire-and-forget deliverer: push to every subscription, Bark when
 * configured, and never surface a delivery failure into the agent loop.
 * @param ctx - host context for logging.
 * @param runtime - the resolved runtime state.
 */
function deliverer(ctx: Context, runtime: PocketRuntime): PocketDeliverer {
  return (payload, urgency) => {
    void (async () => {
      if (!runtime.config.pushEnabled) return
      if (runtime.store.size === 0 && runtime.config.barkUrl === undefined) return
      const material = await runtime.material
      const body = Buffer.from(JSON.stringify(payload), 'utf8')
      let delivered = 0
      let pruned = 0
      for (const record of runtime.store.all()) {
        const result = await deliverToSubscription(record, body, urgency, material)
        if (result.prune) {
          runtime.store.remove(record.endpoint)
          pruned += 1
        } else if (result.ok) {
          delivered += 1
        }
      }
      if (runtime.config.barkUrl !== undefined) {
        const bark = await deliverBark(runtime.config.barkUrl, payload)
        if (bark.ok) delivered += 1
      }
      ctx.logger.info(`pocket: delivered ${delivered} notification(s)${pruned > 0 ? `, pruned ${pruned} stale subscription(s)` : ''}`)
    })().catch((error: unknown) => {
      ctx.logger.warn(`pocket: notification delivery failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
}

/** Encrypt and send to one subscription; bad key material fails soft per subscriber. */
async function deliverToSubscription(
  record: PocketPushSubscriptionRecord,
  body: Buffer,
  urgency: 'high' | 'normal',
  material: VapidMaterial,
): Promise<{ ok: boolean; prune: boolean }> {
  try {
    const encrypted = encryptPushPayload(record.keys.p256dh, record.keys.auth, body)
    return await deliverWebPush(record.endpoint, encrypted, urgency, material)
  } catch {
    return { ok: false, prune: false }
  }
}

/** How long one request to the advertised phone address may take before it counts as unreachable. */
const PHONE_PROBE_TIMEOUT_MS = 2500

/** How long a single-use login token stays exchangeable: one handed to an approved phone, or one shown in the QR. */
const ONE_TIME_LOGIN_TTL_MS = 120_000

/** Answer one remote-status request: GET reads, POST persists the selection. */
async function remoteResponse(request: Request, runtime: PocketRuntime): Promise<Response> {
  if (request.method === 'GET') return jsonResponse(await statusOf(runtime))
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400)
  }
  const prefs = readRemotePrefs(body)
  if (prefs === undefined) {
    return jsonResponse({ error: 'expected { provider: "tailscale" | "tunnel", tunnelUrl?: "https://…" }' }, 400)
  }
  runtime.prefs.write(prefs)
  return jsonResponse(await statusOf(runtime))
}

/** Answer one LAN bind request: bind the LAN address, then report the fresh status. */
export async function lanBindResponse(_request: Request, runtime: PocketRuntime): Promise<Response> {
  const result = await applyLanBind(runtime.webserver)
  if (!result.ok) return jsonResponse({ error: result.error }, result.status)
  return jsonResponse(await statusOf(runtime))
}

/**
 * Answer one QR-ticket request: a single-use login URL for the address the
 * page shows. The page asks per ticket, so its status polling never spends a
 * token.
 * @param _request - the owner's POST; it carries no body.
 * @param runtime - resolved pocket services, including login-URL minting when present.
 * @returns the ticket, or `409` while no address can be reached or no provider mints.
 */
async function qrResponse(_request: Request, runtime: PocketRuntime): Promise<Response> {
  const { phone } = await accessOf(runtime)
  // A blocked target is no target: the page withholds the QR for any blocker,
  // and a ticket for an address the fence refuses only spends the one-time pool.
  const url = phone.blocker === undefined && phone.target !== undefined && runtime.loginUrls !== undefined
    ? runtime.loginUrls.mintOneTimeLoginUrl(phone.target, ONE_TIME_LOGIN_TTL_MS)
    : undefined
  if (url === undefined) {
    return jsonResponse({ error: 'no reachable phone address or login-URL provider: resolve the blockers on the page first' }, 409)
  }
  const ticket: PocketLoginTicket = { url, expiresInMs: ONE_TIME_LOGIN_TTL_MS }
  return jsonResponse(ticket)
}

/** The live server surface: the addresses and port the listener actually serves. */
function surfaceOf(runtime: PocketRuntime): PocketServerSurface {
  const [host = runtime.webStartup.host ?? '127.0.0.1', ...additionalHosts] = runtime.webserver.hosts
  return {
    host,
    ...(additionalHosts.length > 0 ? { additionalHosts } : {}),
    port: runtime.webserver.port ?? runtime.webStartup.port ?? 3080,
    ...(runtime.webStartup.publicUrl !== undefined ? { publicUrl: runtime.webStartup.publicUrl } : {}),
    trustedHosts: [...(runtime.webStartup.trustedHosts ?? [])],
  }
}

/** Probe the machine once and resolve the selected transport into the phone's address and blocker. */
async function accessOf(runtime: PocketRuntime) {
  const [tailscale, cloudflared] = await Promise.all([detectTailscale(), detectCloudflared()])
  const lan = detectLanAddress()
  const remote = runtime.prefs.read()
  const surface = surfaceOf(runtime)
  const tunnelUrl = remote.tunnelUrl ?? surface.publicUrl
  const access = remote.provider === 'tunnel'
    ? tunnelAccess(surface, tunnelUrl)
    : remote.provider === 'lan'
      ? lanAccess(surface, lan.ipv4)
      : phoneAccess(surface, tailscale)
  const phone = await resolvePhone(access)
  // The pairing collect and the QR ticket mint a login URL for the address this page just showed.
  runtime.phoneTarget = access.target
  return { tailscale, cloudflared, lan, remote, surface, tunnelUrl, phone }
}

/** Assemble the remote-status body: surface facts, the probes, and the selected transport. */
async function statusOf(runtime: PocketRuntime): Promise<PocketRemoteStatus> {
  const { tailscale, cloudflared, lan, remote, surface, tunnelUrl, phone } = await accessOf(runtime)
  return {
    server: surface,
    lan,
    tailscale,
    cloudflared,
    remote: { provider: remote.provider, ...(tunnelUrl !== undefined ? { tunnelUrl } : {}) },
    phone: phoneOf(runtime, phone),
    pairing: { requests: runtime.requests.list() },
    pocket: {
      pushEnabled: runtime.config.pushEnabled,
      notifyTurnComplete: runtime.config.notifyTurnComplete,
      barkConfigured: runtime.config.barkUrl !== undefined,
      vapidPublicKey: (await runtime.material).keys.publicKey,
      subscriptions: runtime.store.size,
    },
  }
}

/**
 * Turn the configured guess into a measured answer for advertised addresses.
 *
 * `phoneAccess` can only compare against the authorities this invocation was
 * told about, and the profile patch that carries the fence override is not one
 * of them. Requesting the address settles it: no answer means nothing proxies
 * it yet, and a `403` means the proxy answered but the fence refused.
 * @param access - the configured phone target and trust guess.
 * @returns the same target with the blocker the request proved.
 */
async function resolvePhone(
  access: ReturnType<typeof phoneAccess>,
): Promise<ReturnType<typeof phoneAccess>> {
  const target = access.target
  // A loopback or bind-address target needs no proxy, so configuration settles it.
  if (target === undefined || !target.startsWith('https://')) return access
  try {
    const response = await fetch(new URL('api/pocket/remote', target), {
      signal: AbortSignal.timeout(PHONE_PROBE_TIMEOUT_MS),
    })
    return probeVerdict(response.status) === 'accepted'
      ? { target, trusted: true }
      : { target, trusted: false, blocker: 'untrusted' }
  } catch {
    return { target, trusted: false, blocker: 'not-serving' }
  }
}

/**
 * Attach the phone access URLs: the clean pairing page a phone opens, plus the
 * authenticated link (display copy with its token elided) kept as the manual
 * fallback. A settings page must not print the token verbatim into a
 * screenshot.
 * @param runtime - resolved pocket services, including login-URL minting when present.
 * @param access - the resolved phone target and blocker.
 */
function phoneOf(
  runtime: PocketRuntime,
  access: ReturnType<typeof phoneAccess>,
): PocketPhoneAccess {
  const base = {
    trusted: access.trusted,
    ...(access.blocker !== undefined ? { blocker: access.blocker } : {}),
  }
  if (access.target === undefined) return base
  const url = runtime.loginUrls?.authenticatedUrl(access.target)
  return {
    ...base,
    accessUrl: new URL(PAIRING_PAGE_PATH, access.target).href,
    ...(url === undefined ? {} : { url, display: url.replace(/([?&]token=)[^&]*/u, '$1…') }),
  }
}

/** Answer one owner decision on a pending pairing request. */
async function pairingDecisionResponse(request: Request, runtime: PocketRuntime): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400)
  }
  const decision = readDecision(body)
  if (decision === undefined) {
    return jsonResponse({ error: 'expected { id: string, decision: "allow" | "deny" }' }, 400)
  }
  const result = runtime.requests.decide(decision.id, decision.decision)
  return jsonResponse({ result, requests: runtime.requests.list() })
}

/** Validate one decision body from the wire. */
function readDecision(value: unknown): { id: string; decision: 'allow' | 'deny' } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { id, decision } = value as { id?: unknown; decision?: unknown }
  if (typeof id !== 'string' || id.length === 0) return undefined
  if (decision !== 'allow' && decision !== 'deny') return undefined
  return { id, decision }
}

/** Validate and persist one subscription; the reply carries the VAPID public key. */
async function subscribeResponse(request: Request, runtime: PocketRuntime): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400)
  }
  const record = readSubscription(body)
  if (record === undefined) {
    return jsonResponse({ error: 'expected { endpoint, keys: { p256dh, auth } } with https endpoint and base64url keys' }, 400)
  }
  runtime.store.add(record)
  return jsonResponse({ vapidPublicKey: (await runtime.material).keys.publicKey })
}

/** Deliver one test notification through every configured channel. */
async function testDelivery(runtime: PocketRuntime): Promise<{ delivered: number; subscriptions: number; barkConfigured: boolean }> {
  const payload: PocketPushPayload = { kind: 'turn-end', detail: 'This is a test notification from Prism Pocket' }
  const material = await runtime.material
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  let delivered = 0
  for (const record of runtime.store.all()) {
    const result = await deliverToSubscription(record, body, 'normal', material)
    if (result.prune) runtime.store.remove(record.endpoint)
    else if (result.ok) delivered += 1
  }
  if (runtime.config.barkUrl !== undefined && await deliverBark(runtime.config.barkUrl, payload).then(result => result.ok)) {
    delivered += 1
  }
  return { delivered, subscriptions: runtime.store.size, barkConfigured: runtime.config.barkUrl !== undefined }
}

/** Validate one subscription payload from the wire. */
function readSubscription(value: unknown): PocketPushSubscriptionRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  if (typeof candidate.endpoint !== 'string' || !candidate.endpoint.startsWith('https://')) return undefined
  const keys = candidate.keys
  if (typeof keys !== 'object' || keys === null) return undefined
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return undefined
  if (!isBase64url(keys.p256dh) || !isBase64url(keys.auth)) return undefined
  // RFC 8291 client keys: a 65-byte uncompressed P-256 point and a >=16-byte auth secret.
  const p256dh = Buffer.from(keys.p256dh, 'base64url')
  if (p256dh.byteLength !== 65 || p256dh[0] !== 0x04) return undefined
  if (Buffer.from(keys.auth, 'base64url').byteLength < 16) return undefined
  return { endpoint: candidate.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, addedAt: new Date().toISOString() }
}

/** Strict base64url check for subscription key material. */
function isBase64url(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, 'base64url').byteLength > 0
}

/** JSON response helper. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
}

/** Read the harness home from the boot-provided path helper. */
function homeOf(ctx: Context): string {
  const provider: unknown = ctx.get('dshHomePath')
  if (typeof provider !== 'function') {
    throw new Error('pocket: the dshHomePath service is required to locate pocket storage')
  }
  const value: unknown = Reflect.apply(provider, undefined, [])
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('pocket: dshHomePath returned a non-string path')
  }
  return value
}

/**
 * Bot routes: one authenticated list/action endpoint on the `/api` channel,
 * plus the two callback channels' unauthenticated webserver routes whose
 * requests the platforms sign. The action endpoint fails loud: unknown
 * channels, unknown actions, and configs that fail validation answer 400
 * with the offending field named.
 *
 * @module @prism/prism-pocket/bots
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { BotChannelId } from './types.ts'
import { BOT_CHANNELS, BOT_CHANNEL_KINDS, BOT_SECRET_FIELDS, botCallbackPath } from './types.ts'
import type { BotStore } from './store.ts'
import type { BotSupervisor } from './supervisor.ts'
import { mergeBotConfig, readBotConfig, summarizeConfig } from './validate.ts'
import { readWechatCallback, toWechatInbound, fetchWechatAccessToken, verifyWechatCallback, resolveWechatVerifyEcho } from './adapters/wechat.ts'
import { readWhatsappMessages, toWhatsappInbound, resolveWhatsappVerifyChallenge, verifyWhatsappSignature } from './adapters/whatsapp.ts'
import type { ConnectorStatus } from './connectors.ts'
import { PATROL_TIMING_KINDS, type PatrolLike, type PatrolTiming } from './patrol.ts'
import type { BotInbound, WechatConfig, WhatsappConfig } from './types.ts'

/** The longest prompt one patrol task may carry. */
const PATROL_PROMPT_MAX_CHARS = 2000
import { callbackSignature, timestampFresh, timingSafeStringEquals } from './shared/sign.ts'
import { readXmlField } from './shared/xml.ts'

/** The authenticated list/action route (defined in `src/routes.ts` beside its siblings). */
export { POCKET_BOTS_PATH } from '../routes.ts'

/** One role's view as the list route renders it. */
export interface BotRoleView {
  readonly id: string
  readonly name?: string
  /** The stored persona text, when one is set. */
  readonly persona?: string
  readonly sessionId?: string
  readonly chatId?: string
  /** The role's active claim code, generated on first read. */
  readonly pairingCode: string
}

/** One channel's view as the list route renders it. */
export interface BotChannelView {
  readonly channel: BotChannelId
  readonly kind: 'outbound' | 'callback'
  readonly enabled: boolean
  readonly status: string
  readonly detail?: string
  readonly fields: readonly { readonly name: string; readonly set: boolean }[]
  /** Stored values of the non-secret fields, so the form can reflect them. */
  readonly values: Readonly<Record<string, string>>
  readonly roles: readonly BotRoleView[]
  readonly callbackPath?: string
}

/** What the list route answers. */
export interface BotListView {
  readonly bots: readonly BotChannelView[]
  /** The connector channels' account status, in page order; empty when the connector registry is absent. */
  readonly connectors: readonly ConnectorStatus[]
}

/** How the routes deliver inbound chat messages (ask relay already consumed). */
export interface BotRouteDeps {
  readonly store: BotStore
  readonly supervisor: BotSupervisor
  readonly deliverInbound: (channel: BotChannelId, message: BotInbound) => Promise<void>
  readonly warn: (detail: string) => void
  /** The connector channels' current account status; absent without the connector registry. */
  readonly connectorStatus?: () => readonly ConnectorStatus[]
  /** The patrol scheduler; absent when the host provides no schedule service. */
  readonly patrol?: PatrolLike
}

/** Build every channel's view for the list route. */
export function listView(deps: Pick<BotRouteDeps, 'store' | 'supervisor'> & Partial<Pick<BotRouteDeps, 'connectorStatus'>>): BotListView {
  return {
    connectors: deps.connectorStatus?.() ?? [],
    bots: BOT_CHANNELS.map(channel => {
      const entry = deps.store.entry(channel)
      const state = deps.supervisor.state(channel)
      const config = entry?.config
      const roles = entry === undefined
        ? []
        : entry.roles.map(role => ({
          id: role.id,
          ...(role.name !== undefined ? { name: role.name } : {}),
          ...(role.persona !== undefined ? { persona: role.persona } : {}),
          ...(role.sessionId !== undefined ? { sessionId: role.sessionId } : {}),
          ...(role.chatId !== undefined ? { chatId: role.chatId } : {}),
          pairingCode: deps.store.rolePairingCode(channel, role.id),
        }))
      return {
        channel,
        kind: BOT_CHANNEL_KINDS[channel],
        enabled: entry?.enabled === true,
        status: state.status,
        ...(state.detail !== undefined ? { detail: state.detail } : {}),
        fields: config === undefined ? [] : summarizeConfig(config),
        values: plainValues(channel, config),
        roles,
        ...(BOT_CHANNEL_KINDS[channel] === 'callback' ? { callbackPath: botCallbackPath(channel) } : {}),
      }
    }),
  }
}

/** The stored values of the non-secret fields, for the form to reflect. */
function plainValues(channel: BotChannelId, config: import('./types.ts').BotConfig | undefined): Readonly<Record<string, string>> {
  if (config === undefined) return {}
  const secrets = new Set(BOT_SECRET_FIELDS[channel])
  const values: Record<string, string> = {}
  for (const [name, value] of Object.entries({ ...config.fields })) {
    if (!secrets.has(name) && typeof value === 'string' && value.length > 0) values[name] = value
  }
  return values
}

/** The longest persona text one role may carry. */
const PERSONA_MAX_CHARS = 4000

/** The longest display name one role may carry. */
const NAME_MAX_CHARS = 100

/** The POST body, validated before use; role actions are channel-scoped. */
export type BotActionRequest =
  | { readonly action: 'config'; readonly channel: BotChannelId; readonly config: unknown; readonly enabled: boolean }
  | { readonly action: 'start' | 'stop' | 'test'; readonly channel: BotChannelId }
  | { readonly action: 'roleAdd'; readonly channel: BotChannelId; readonly name?: string; readonly persona?: string }
  | { readonly action: 'roleUpdate'; readonly channel: BotChannelId; readonly roleId: string; readonly name?: string; readonly persona?: string }
  | { readonly action: 'roleRemove'; readonly channel: BotChannelId; readonly roleId: string }
  | { readonly action: 'rotatePairing'; readonly channel: BotChannelId; readonly roleId: string }
  | { readonly action: 'bindSession'; readonly channel: BotChannelId; readonly roleId: string; readonly sessionId: string }
  | { readonly action: 'patrolCreate'; readonly channel: BotChannelId; readonly roleId: string; readonly prompt: string; readonly timing: PatrolTiming }

/** Read one optional bounded text field; absent and non-string both read as unset. */
function optionalText(source: Record<string, unknown>, field: string, cap: number): string | undefined {
  const value = source[field]
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text.length > cap) throw new Error(`"${field}" exceeds ${cap} characters`)
  return text
}

/** Read one required non-empty identifier field. */
function requiredId(source: Record<string, unknown>, field: string): string {
  const value = source[field]
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`"${field}" is required`)
  return value.trim()
}

/** Read one action request; anything else is a 400. */
export function readBotAction(value: unknown): BotActionRequest {
  if (typeof value !== 'object' || value === null) throw new Error('expected a JSON body')
  const record = value as { channel?: unknown; action?: unknown; config?: unknown; enabled?: unknown; roleId?: unknown; sessionId?: unknown; name?: unknown; persona?: unknown; timing?: unknown }
  if (typeof record.channel !== 'string' || !BOT_CHANNELS.includes(record.channel as BotChannelId)) {
    throw new Error(`unknown channel: ${String(record.channel)}`)
  }
  const channel = record.channel as BotChannelId
  if (record.action === 'config') {
    return { action: 'config', channel, config: record.config, enabled: record.enabled === true }
  }
  if (record.action === 'start' || record.action === 'stop' || record.action === 'test') {
    return { action: record.action, channel }
  }
  if (record.action === 'roleAdd') {
    const name = optionalText(record, 'name', NAME_MAX_CHARS)
    const persona = optionalText(record, 'persona', PERSONA_MAX_CHARS)
    return {
      action: 'roleAdd',
      channel,
      ...(name !== undefined ? { name } : {}),
      ...(persona !== undefined ? { persona } : {}),
    }
  }
  if (record.action === 'roleUpdate') {
    const name = optionalText(record, 'name', NAME_MAX_CHARS)
    const persona = optionalText(record, 'persona', PERSONA_MAX_CHARS)
    return {
      action: 'roleUpdate',
      channel,
      roleId: requiredId(record, 'roleId'),
      ...(name !== undefined ? { name } : {}),
      ...(persona !== undefined ? { persona } : {}),
    }
  }
  if (record.action === 'roleRemove') {
    return { action: 'roleRemove', channel, roleId: requiredId(record, 'roleId') }
  }
  if (record.action === 'rotatePairing') {
    return { action: 'rotatePairing', channel, roleId: requiredId(record, 'roleId') }
  }
  if (record.action === 'bindSession') {
    // An empty sessionId unbinds; anything else names the session to bind.
    const sessionId = record.sessionId
    if (typeof sessionId !== 'string') throw new Error('"sessionId" is required')
    return { action: 'bindSession', channel, roleId: requiredId(record, 'roleId'), sessionId: sessionId.trim() }
  }
  if (record.action === 'patrolCreate') {
    const prompt = optionalText(record, 'prompt', PATROL_PROMPT_MAX_CHARS)
    if (prompt === undefined || prompt.length === 0) throw new Error('"prompt" is required')
    const timing = record.timing
    if (typeof timing !== 'object' || timing === null) throw new Error('"timing" must be a timing object')
    const kind = (timing as { kind?: unknown }).kind
    if (typeof kind !== 'string' || !PATROL_TIMING_KINDS.includes(kind as PatrolTiming['kind'])) {
      throw new Error('"timing.kind" must be one of after/at/every/daily/weekly/cron/rrule')
    }
    return { action: 'patrolCreate', channel, roleId: requiredId(record, 'roleId'), prompt, timing: timing as PatrolTiming }
  }
  throw new Error(`unknown action: ${String(record.action)}`)
}

/**
 * Run one validated action; the reply is always JSON.
 * @param request - the validated request.
 * @param deps - the route dependencies.
 * @returns the response body; `error` carries the failure detail when one applies.
 */
export async function runBotAction(request: BotActionRequest, deps: BotRouteDeps): Promise<unknown> {
  const { channel, action } = request
  if (action === 'roleAdd') {
    if (deps.store.entry(channel) === undefined) throw new Error(`${channel} has no stored config`)
    const role = deps.store.addRole(channel, {
      ...(request.name !== undefined ? { name: request.name } : {}),
      ...(request.persona !== undefined ? { persona: request.persona } : {}),
    })
    return { ...listView(deps), created: role.id }
  }
  if (action === 'roleUpdate') {
    if (!deps.store.updateRole(channel, request.roleId, {
      ...(request.name !== undefined ? { name: request.name } : {}),
      ...(request.persona !== undefined ? { persona: request.persona } : {}),
    })) throw new Error(`unknown role: ${request.roleId}`)
    return listView(deps)
  }
  if (action === 'roleRemove') {
    if (!deps.store.removeRole(channel, request.roleId)) {
      throw new Error(`cannot remove role ${request.roleId}: unknown, or the channel's last role`)
    }
    return listView(deps)
  }
  if (action === 'rotatePairing') {
    deps.store.rotateRolePairingCode(channel, request.roleId)
    return listView(deps)
  }
  if (action === 'bindSession') {
    if (request.sessionId.length === 0) {
      if (!deps.store.unbindRole(channel, request.roleId)) throw new Error(`unknown role: ${request.roleId}`)
      return listView(deps)
    }
    // The store fails loud on an unknown role and on a held session.
    deps.store.bindRole(channel, request.roleId, request.sessionId)
    return listView(deps)
  }
  if (action === 'patrolCreate') {
    if (deps.patrol === undefined) throw new Error('the host provides no scheduler')
    const sessionId = deps.store.role(channel, request.roleId)?.sessionId
    if (sessionId === undefined) throw new Error(`role ${request.roleId} has no bound session`)
    const created = await deps.patrol.createForSession(sessionId, request.prompt, request.timing)
    return { ...listView(deps), created: created.id }
  }
  if (action === 'config') {
    const stored = deps.store.config(channel)
    const config = stored === undefined
      ? readBotConfig(channel, request.config)
      : mergeBotConfig(channel, request.config, stored)
    deps.store.setConfig(config)
    if (request.enabled === true || deps.supervisor.handle(channel) !== undefined) {
      if (!deps.store.setEnabled(channel, true)) throw new Error('enable requires a stored config')
      await deps.supervisor.start(channel, config)
    }
    return listView(deps)
  }
  if (action === 'start') {
    const config = deps.store.config(channel)
    if (config === undefined) throw new Error(`${channel} has no stored config`)
    if (!deps.store.setEnabled(channel, true)) throw new Error(`${channel} could not be enabled`)
    await deps.supervisor.start(channel, config)
    return listView(deps)
  }
  if (action === 'stop') {
    deps.store.setEnabled(channel, false)
    await deps.supervisor.stop(channel)
    return listView(deps)
  }
  // test: probe the credentials without sending; a stopped channel starts once to probe
  // and stops again, so the switch state is untouched.
  const config = deps.store.config(channel)
  if (config === undefined) throw new Error(`${channel} has no stored config`)
  const running = deps.supervisor.handle(channel)
  if (running !== undefined) {
    await running.probe()
    return listView(deps)
  }
  await deps.supervisor.start(channel, config)
  if (deps.supervisor.handle(channel) === undefined) {
    throw new Error(deps.supervisor.state(channel).detail ?? `${channel} failed to start for the probe`)
  }
  await deps.supervisor.stop(channel)
  return listView(deps)
}

/** Largest callback body accepted; platform deliveries stay far below it. */
const CALLBACK_BODY_LIMIT_BYTES = 1024 * 1024

/** Collect one webserver request body as UTF-8 text, refusing oversized bodies. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const piece = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    total += piece.byteLength
    if (total > CALLBACK_BODY_LIMIT_BYTES) throw new Error('callback body exceeds 1 MiB')
    chunks.push(piece)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Reply with a plain text body and status. */
function reply(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(body)
}

/**
 * Register the two callback channels' webserver routes. Every route
 * validates its platform's signature before processing; a channel without a
 * stored config answers 404, and a failed verification answers 403.
 * @param ctx - host context; registration rides `ctx.effect`.
 * @param webserver - the webserver service.
 * @param deps - the route dependencies.
 */
export function registerBotCallbackRoutes(
  ctx: Context,
  webserver: { register(route: { kind: 'exact'; path: string; /** Declared per route: the webserver demands a session for a route without a policy, and the calling platform has none. */ auth: 'anonymous'; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }): () => void },
  deps: BotRouteDeps,
): void {
  const wechatHandler = callbackHandler('wechat', deps.warn, async (request, url, body) => {
    const config = deps.store.config('wechat')?.fields as WechatConfig | undefined
    if (config === undefined) return { status: 404, body: 'not configured' }
    const signature = url.searchParams.get('signature') ?? ''
    const timestamp = url.searchParams.get('timestamp') ?? ''
    const nonce = url.searchParams.get('nonce') ?? ''
    if (request.method === 'GET') {
      const echo = url.searchParams.get('echostr') ?? ''
      if (!verifyWechatCallback(config.token, signature, timestamp, nonce) || !timestampFresh(timestamp)) {
        return { status: 403, body: 'signature mismatch' }
      }
      // The echo is plaintext in plain mode and a cipher in encrypted mode; return what decrypts.
      const decrypted = resolveWechatVerifyEcho(config, echo)
      return { status: 200, body: decrypted ?? echo }
    }
    const encrypt = readXmlField(body, 'Encrypt') ?? ''
    const encryptedMode = encrypt.length > 0
    const signatureMatches = verifyWechatCallback(config.token, signature, timestamp, nonce)
      || (encryptedMode && timingSafeStringEquals(callbackSignatureOf(config.token, timestamp, nonce, encrypt), signature))
    if (!signatureMatches || !timestampFresh(timestamp)) return { status: 403, body: 'signature mismatch' }
    if (!encryptedMode) return { status: 200, body: 'success' }
    const message = readWechatCallback(config, body)
    if (message !== undefined) {
      // Media bytes download lazily through a cached token inside resolve(),
      // so the callback answers fast, strangers never trigger downloads, and
      // a multi-image burst does not hammer the token endpoint.
      const tokenCache: { token: string; expiresAt: number } = { token: '', expiresAt: 0 }
      const getToken = async (): Promise<string> => {
        if (tokenCache.token !== '' && Date.now() < tokenCache.expiresAt) return tokenCache.token
        const minted = await fetchWechatAccessToken({ appId: config.appId, appSecret: config.appSecret })
        tokenCache.token = minted.token
        // Refresh a minute early so an in-flight download never rides an expired token.
        tokenCache.expiresAt = Date.now() + Math.max(60, minted.expiresIn - 60) * 1000
        return tokenCache.token
      }
      const inbound = toWechatInbound(message, getToken)
      if (inbound !== undefined) await deps.deliverInbound('wechat', inbound)
    }
    return { status: 200, body: 'success' }
  })

  const whatsappHandler = callbackHandler('whatsapp', deps.warn, async (request, url, body) => {
    const config = deps.store.config('whatsapp')?.fields as WhatsappConfig | undefined
    if (config === undefined) return { status: 404, body: 'not configured' }
    if (request.method === 'GET') {
      const challenge = resolveWhatsappVerifyChallenge(Object.fromEntries(url.searchParams), config.verifyToken)
      if (challenge === undefined) return { status: 403, body: 'verification failed' }
      return { status: 200, body: challenge }
    }
    const signature = request.headers['x-hub-signature-256'] ?? ''
    if (typeof signature !== 'string' || !verifyWhatsappSignature(config.appSecret, body, signature)) {
      return { status: 403, body: 'signature mismatch' }
    }
    try {
      // Group messages admit only when the bot's number is among the mentions
      // (fail-closed without any identity hint), with the @ segment stripped.
      for (const message of readWhatsappMessages(JSON.parse(body), { phoneNumberId: config.phoneNumberId })) {
        await deps.deliverInbound('whatsapp', toWhatsappInbound(message, config.accessToken))
      }
    } catch (cause: unknown) {
      // A body that fails to parse is answered 200 so Meta stops retrying; the detail is logged.
      deps.warn(`whatsapp callback body did not parse: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
    return { status: 200, body: 'OK' }
  })

  ctx.effect(() => webserver.register({ kind: 'exact', path: botCallbackPath('wechat'), auth: 'anonymous', handler: wechatHandler }), 'pocket: wechat callback')
  ctx.effect(() => webserver.register({ kind: 'exact', path: botCallbackPath('whatsapp'), auth: 'anonymous', handler: whatsappHandler }), 'pocket: whatsapp callback')
}

/** The WeChat-family 4-part signature used by encrypted POSTs. */
function callbackSignatureOf(token: string, timestamp: string, nonce: string, encrypt: string): string {
  return callbackSignature(token, timestamp, nonce, encrypt)
}

/** One callback handler skeleton: body collection plus a per-platform async. */
function callbackHandler(
  channel: BotChannelId,
  warn: (detail: string) => void,
  handle: (request: IncomingMessage, url: URL, body: string) => Promise<{ status: number; body: string }>,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (request, res) => {
    try {
      const host = request.headers.host ?? 'localhost'
      const url = new URL(request.url ?? `/${channel}`, `http://${host}`)
      const body = request.method === 'POST' ? await readBody(request) : ''
      const outcome = await handle(request, url, body)
      reply(res, outcome.status, outcome.body)
    } catch (cause: unknown) {
      warn(`${channel} callback failed: ${cause instanceof Error ? cause.message : String(cause)}`)
      reply(res, 500, 'internal error')
    }
  }
}

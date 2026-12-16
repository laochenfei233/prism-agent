/**
 * Prism Peer Host plugin: device identity, LAN discovery, signed pairing,
 * authenticated UDP links, and the local JSON routes that manage them.
 * DSH work routing over these links is not part of this layer.
 *
 * @module @prism/prism-peer
 */
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DiscoveryService, type DiscoveredDevice } from './discovery.ts'
import { IdentityStore, publicKeyOf } from './identity.ts'
import { createAccept, createInvite, PairingStore, pairingCode, readAccept, readInvite } from './pairing.ts'
import { PeerEndpoint, type PeerDownReason } from './transport.ts'
import { isConnectionBridgeLike, isGatewayBridgeLike, PeerBridge, type BridgeResponse, type ConnectionBridgeLike, type GatewayBridgeLike } from './bridge.ts'
import { injectViewerCarrier } from './viewer.ts'
import type { DeviceIdentity, PeerCandidate, PeerPermission } from './types.ts'

export { createInvite, readInvite, createAccept, readAccept, pairingCode, PairingStore, normalizeCandidates } from './pairing.ts'
export { generateIdentity, fingerprint, IdentityStore } from './identity.ts'
export { PeerEndpoint } from './transport.ts'
export { PeerBridge, isAllowed } from './bridge.ts'
export { injectViewerCarrier, VIEWER_CARRIER_SCRIPT } from './viewer.ts'
export { DiscoveryService, DISCOVERY_GROUP, DISCOVERY_PORT } from './discovery.ts'
export type * from './types.ts'

export const name = 'prism-peer'
export const inject = ['connection', 'dshHomePath', 'webServer']

/** The Host context subset this plugin uses; tests can provide it structurally. */
export interface PeerHostContext {
  get(name: string): unknown
  effect(fn: () => (() => void) | void, label?: string): unknown
}

/** Plugin configuration. */
export interface Config {
  /** Start discovery and the peer UDP endpoint. */
  enabled?: boolean
  /** Display name announced to other devices. */
  name?: string
  /** UDP port of the peer endpoint; 0 selects an ephemeral port. */
  port?: number
  /** Start LAN multicast discovery. */
  discovery?: boolean
  /** Heartbeat interval in milliseconds for established peer links. */
  heartbeatMs?: number
}

const STATUS_PATH = '/api/peer/status'
const INVITE_PATH = '/api/peer/invite'
const ACCEPT_PATH = '/api/peer/accept'
const CONFIRM_PATH = '/api/peer/confirm'
const COMPLETE_PATH = '/api/peer/complete'
const PERMISSION_PATH = '/api/peer/permission'
const REVOKE_PATH = '/api/peer/revoke'
const DISCOVERED_PATH = '/api/peer/discovered'
const CONNECT_PATH = '/api/peer/connect'
const SUMMARY_PATH = '/api/peer/summary'
const FORWARD_PATH = '/api/peer/forward'
const STREAM_PATH = '/api/peer/stream'
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const
const SUMMARY_TIMEOUT_MS = 5_000

interface ConnectionRoute {
  readonly fetch: {
    register(route: {
      path: string
      methods: string[]
      requestBody: 'buffered'
      fetch(request: Request): Promise<Response>
    }): () => void
  }
}

interface WebServerLike {
  tapIndex(transform: (html: string) => string): () => void
}

function isWebServerLike(value: unknown): value is WebServerLike {
  return value !== null && typeof value === 'object' && typeof (value as { tapIndex?: unknown }).tapIndex === 'function'
}

interface PendingAccept {
  readonly invite: import('./types.ts').InvitePayload
  readonly acceptToken: string
  readonly code: string
  readonly peer: ReturnType<typeof publicKeyOf>
  readonly expires: number
}

/** One running Host peer runtime. */
class PeerRuntime {
  identity: DeviceIdentity | undefined
  endpoint: PeerEndpoint | undefined
  discovery: DiscoveryService | undefined
  startupError: string | undefined
  bridge: PeerBridge | undefined
  readonly store: PairingStore
  readonly identityStore: IdentityStore
  readonly pending = new Map<string, PendingAccept>()
  readonly candidates = new Map<string, readonly PeerCandidate[]>()
  readonly reconnects = new Map<string, ReturnType<typeof setTimeout>>()
  readonly reconnecting = new Set<string>()
  disposed = false

  constructor(home: string, private readonly connection: ConnectionBridgeLike | undefined, private readonly gateway: GatewayBridgeLike | undefined) {
    this.identityStore = new IdentityStore(join(home, 'prism-peer', 'identity.json'))
    this.store = new PairingStore(join(home, 'prism-peer', 'pairing.json'))
  }

  async start(config: Required<Pick<Config, 'name' | 'port' | 'discovery' | 'heartbeatMs'>>): Promise<void> {
    await this.store.load()
    const identity = await this.identityStore.loadOrCreate(config.name)
    let bridge: PeerBridge | undefined
    const endpoint = new PeerEndpoint(identity, id => this.store.trustedById(id)?.key, (peerId, data) => {
      bridge?.handleMessage(peerId, data)
    }, undefined, {
      heartbeatMs: config.heartbeatMs,
      onPeerDown: (peerId, reason) => { this.onPeerDown(peerId, reason) },
    })
    await endpoint.listen(config.port, '0.0.0.0')
    bridge = new PeerBridge(endpoint, this.connection, this.gateway, id => this.store.trustedById(id)?.permission)
    this.identity = identity
    this.endpoint = endpoint
    this.bridge = bridge
    if (config.discovery) {
      const discovery = new DiscoveryService(identity, endpoint.port, device => { void this.onDiscovered(device) })
      await discovery.start()
      this.discovery = discovery
    }
  }

  rememberCandidates(id: string, candidates: readonly PeerCandidate[]): void {
    const merged: PeerCandidate[] = []
    const seen = new Set<string>()
    for (const candidate of [...candidates, ...(this.candidates.get(id) ?? [])]) {
      const key = `${candidate.host}:${candidate.port}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(candidate)
      if (merged.length >= 8) break
    }
    this.candidates.set(id, merged)
  }

  async onDiscovered(device: DiscoveredDevice): Promise<void> {
    const record = this.store.trustedById(device.id)
    if (record === undefined || this.endpoint?.isConnected(device.id) === true) return
    const candidates: PeerCandidate[] = [{ host: device.host, port: device.port }]
    this.rememberCandidates(device.id, candidates)
    await this.tryConnect(device.id, record.key, candidates)
  }

  async tryConnect(id: string, key: import('./types.ts').DevicePublicKey, candidates: readonly PeerCandidate[]): Promise<boolean> {
    const endpoint = this.endpoint
    if (endpoint === undefined || this.disposed) return false
    try {
      await endpoint.connect(key, candidates)
      this.rememberCandidates(id, candidates)
      this.clearReconnect(id)
      return true
    } catch {
      // Discovery and background reconnects are best-effort; status still shows the peer.
      return false
    }
  }

  onPeerDown(peerId: string, reason: PeerDownReason): void {
    this.bridge?.handlePeerDown(peerId)
    if (reason === 'replaced') return
    this.scheduleReconnect(peerId, 0)
  }

  scheduleReconnect(peerId: string, attempt: number): void {
    if (this.disposed || this.reconnects.has(peerId) || this.reconnecting.has(peerId)) return
    const delay = RECONNECT_DELAYS_MS[attempt]
    const candidates = this.candidates.get(peerId)
    if (delay === undefined || candidates === undefined) return
    if (this.store.trustedById(peerId) === undefined) return
    const timer = setTimeout(() => {
      this.reconnects.delete(peerId)
      if (this.disposed || this.endpoint?.isConnected(peerId) === true) return
      const record = this.store.trustedById(peerId)
      const latest = this.candidates.get(peerId)
      if (record === undefined || latest === undefined) return
      this.reconnecting.add(peerId)
      void this.endpoint?.connect(record.key, latest, 2_000).then(() => {
        this.reconnecting.delete(peerId)
        this.rememberCandidates(peerId, latest)
      }, () => {
        this.reconnecting.delete(peerId)
        this.scheduleReconnect(peerId, attempt + 1)
      })
    }, delay)
    timer.unref?.()
    this.reconnects.set(peerId, timer)
  }

  clearReconnect(peerId: string): void {
    const timer = this.reconnects.get(peerId)
    if (timer !== undefined) clearTimeout(timer)
    this.reconnects.delete(peerId)
  }

  connectDiscovered(id: string): void {
    const device = this.discovery?.devices().find(item => item.id === id)
    const record = this.store.trustedById(id)
    if (device === undefined || record === undefined) return
    const candidates: PeerCandidate[] = [{ host: device.host, port: device.port }]
    this.rememberCandidates(id, candidates)
    this.clearReconnect(id)
    void this.tryConnect(id, record.key, candidates)
  }

  status() {
    return {
      enabled: this.endpoint !== undefined,
      error: this.startupError,
      identity: this.identity === undefined ? undefined : publicKeyOf(this.identity),
      port: this.endpoint?.port ?? null,
      devices: this.store.devices().map(device => ({
        id: device.key.id,
        name: device.key.name,
        key: device.key,
        permission: device.permission,
        pairedAt: device.pairedAt,
        connected: this.endpoint?.isConnected(device.key.id) === true,
      })),
      discovered: this.discovery?.devices() ?? [],
    }
  }

  async connect(id: string, candidates: readonly PeerCandidate[]): Promise<void> {
    if (this.endpoint === undefined) throw new Error('peer endpoint is not enabled')
    const record = this.store.trustedById(id)
    if (record === undefined) throw new Error('device is not paired')
    await this.endpoint.connect(record.key, candidates)
    this.rememberCandidates(id, candidates)
    this.clearReconnect(id)
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.reconnects.values()) clearTimeout(timer)
    this.reconnects.clear()
    this.reconnecting.clear()
    this.candidates.clear()
    this.bridge?.dispose()
    this.bridge = undefined
    this.discovery?.stop()
    this.discovery = undefined
    this.endpoint?.dispose()
    this.endpoint = undefined
    this.pending.clear()
  }
}

/** Register the Prism Peer Host surface. */
export function apply(ctx: PeerHostContext, config: Config = {}): void {
  const resolved = resolveConfig(config)
  const connection = ctx.get('connection') as ConnectionRoute
  const homeProvider = ctx.get('dshHomePath')
  if (typeof homeProvider !== 'function') throw new Error('prism-peer: dshHomePath is required')
  const home: unknown = Reflect.apply(homeProvider, undefined, [])
  if (typeof home !== 'string' || home.length === 0) throw new Error('prism-peer: dshHomePath returned no path')
  const rawConnection = ctx.get('connection')
  const bridgeConnection = isConnectionBridgeLike(rawConnection) ? rawConnection : undefined
  const rawGateway = ctx.get('typertGateway')
  const gateway = isGatewayBridgeLike(rawGateway) ? rawGateway : undefined
  const webServer = isWebServerLike(ctx.get('webServer')) ? ctx.get('webServer') as WebServerLike : undefined
  const runtime = new PeerRuntime(home, bridgeConnection, gateway)

  ctx.effect(() => () => runtime.dispose(), 'prism-peer: runtime')

  if (resolved.enabled && webServer !== undefined) {
    ctx.effect(() => webServer.tapIndex(html => injectViewerCarrier(html)), 'prism-peer: remote viewer carrier')
  }

  if (resolved.enabled) {
    // Activation starts asynchronous work; routes answer "starting" until it
    // completes, and a failed start stays visible in the status route.
    void runtime.start({
      name: resolved.name, port: resolved.port, discovery: resolved.discovery, heartbeatMs: resolved.heartbeatMs,
    }).catch((error: unknown) => {
      runtime.dispose()
      runtime.startupError = error instanceof Error ? error.message : 'peer startup failed'
    })
  }

  const register = (path: string, methods: string[], fetch: (request: Request) => Promise<Response>): void => {
    ctx.effect(() => connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }), `prism-peer: ${path}`)
  }

  register(STATUS_PATH, ['GET'], async () => json(runtime.status()))

  register(DISCOVERED_PATH, ['GET'], async () => json(runtime.status().discovered))

  register(INVITE_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const identity = runtime.identity
    if (identity === undefined || runtime.endpoint === undefined) return json({ error: 'peer endpoint is not enabled' }, 409)
    const ttlMs = ttlFrom(body)
    if (ttlMs === undefined) return json({ error: 'ttlSeconds must be 30..3600' }, 400)
    const candidates = candidatesOf(body)
    if (candidates === undefined) return json({ error: 'candidates must be a bounded host/port list' }, 400)
    const token = createInvite(identity, { ttlMs, candidates })
    return json({ token })
  })

  register(ACCEPT_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const inviteToken = stringOf(body.inviteToken)
    if (inviteToken === undefined) return json({ error: 'inviteToken is required' }, 400)
    const invite = readInvite(inviteToken)
    if (invite === undefined) return json({ error: 'invitation is invalid or expired' }, 400)
    if (runtime.identity === undefined) return json({ error: 'peer endpoint is not enabled' }, 409)
    const candidates = candidatesOf(body)
    if (candidates === undefined) return json({ error: 'candidates must be a bounded host/port list' }, 400)
    const { token, code } = createAccept(invite, runtime.identity, { candidates })
    const accept = readAccept(token, invite)
    if (accept === undefined) return json({ error: 'could not create acceptance' }, 500)
    const pairingId = accept.nonce
    runtime.pending.set(pairingId, {
      invite, acceptToken: token, code, peer: publicKeyOf(invite), expires: accept.exp,
    })
    return json({ token, code, pairingId, peer: publicKeyOf(invite) })
  })

  register(CONFIRM_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const pairingId = stringOf(body.pairingId)
    const code = stringOf(body.code)
    if (pairingId === undefined || code === undefined) return json({ error: 'pairingId and code are required' }, 400)
    const pending = runtime.pending.get(pairingId)
    if (pending === undefined || pending.expires <= Date.now()) {
      runtime.pending.delete(pairingId)
      return json({ error: 'pairing request is missing or expired' }, 404)
    }
    if (runtime.pending.size > 64) {
      for (const [key, value] of runtime.pending) if (value.expires <= Date.now()) runtime.pending.delete(key)
    }
    const codeOk = code === pending.code
    if (!codeOk) return json({ error: 'verification code does not match' }, 403)
    const consumed = await runtime.store.consume(pending.invite.nonce, pending.invite.exp)
    if (!consumed) return json({ error: 'invitation was already used' }, 409)
    await runtime.store.trust(pending.peer, 'observe')
    runtime.pending.delete(pairingId)
    runtime.connectDiscovered(pending.peer.id)
    return json({ peer: pending.peer, permission: 'observe' })
  })

  register(COMPLETE_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const inviteToken = stringOf(body.inviteToken)
    const acceptToken = stringOf(body.acceptToken)
    const code = stringOf(body.code)
    if (inviteToken === undefined || acceptToken === undefined || code === undefined) {
      return json({ error: 'inviteToken, acceptToken, and code are required' }, 400)
    }
    const invite = readInvite(inviteToken)
    if (invite === undefined || invite.id !== runtime.identity?.id) return json({ error: 'invitation is invalid or expired' }, 400)
    const accept = readAccept(acceptToken, invite)
    if (accept === undefined) return json({ error: 'acceptance is invalid or expired' }, 400)
    if (pairingCode(invite, accept) !== code) return json({ error: 'verification code does not match' }, 403)
    const consumed = await runtime.store.consume(invite.nonce, invite.exp)
    if (!consumed) return json({ error: 'invitation was already used' }, 409)
    const peer = publicKeyOf(accept)
    await runtime.store.trust(peer, 'observe')
    runtime.connectDiscovered(peer.id)
    return json({ peer, permission: 'observe' })
  })

  register(CONNECT_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const id = stringOf(body.id)
    if (id === undefined) return json({ error: 'id is required' }, 400)
    const candidates = body.candidates === undefined ? [] : candidatesOf(body)
    if (candidates === undefined) return json({ error: 'candidates must be a bounded host/port list' }, 400)
    const record = runtime.store.trustedById(id)
    if (record === undefined) return json({ error: 'device is not paired' }, 404)
    if (runtime.endpoint === undefined) return json({ error: 'peer endpoint is not enabled' }, 409)
    let selected = candidates
    if (selected.length === 0) {
      const discovered = runtime.discovery?.devices().find(device => device.id === id)
      if (discovered === undefined) return json({ error: 'no candidate address is available' }, 400)
      selected = [{ host: discovered.host, port: discovered.port }]
    }
    try {
      await runtime.connect(id, selected)
      return json({ id, connected: true })
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'connect failed' }, 502)
    }
  })

  register(SUMMARY_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const id = stringOf(body.id)
    if (id === undefined) return json({ error: 'id is required' }, 400)
    if (runtime.store.trustedById(id) === undefined) return json({ error: 'device is not paired' }, 403)
    const bridge = runtime.bridge
    if (runtime.endpoint === undefined || bridge === undefined) return json({ error: 'peer endpoint is not enabled' }, 409)
    if (!runtime.endpoint.isConnected(id)) return json({ error: 'peer is not connected' }, 409)
    try {
      const rpcId = randomBytes(12).toString('base64url')
      const response = await bridge.call(
        id, '/api/session/list', 'POST', { 'content-type': 'application/json' },
        JSON.stringify({
          type: 'client-request', rpcId,
          method: 'session/list', payload: { args: { _request: {} } },
        }),
        SUMMARY_TIMEOUT_MS,
      )
      const parsed = parseSummaryResponse(response, rpcId)
      if ('error' in parsed) return json({ error: parsed.error }, 502)
      const liveSessions = parsed.sessions.filter(session => session.agentAvailable)
      const approvals = await Promise.all(liveSessions.slice(0, 12).map(async session => await sessionHasPendingApproval(bridge, id, session.sessionId)))
      const pending = approvals.filter(Boolean).length
      return json({
        id, total: parsed.total, running: parsed.running, pending,
        sessions: parsed.sessions.map(session => ({
          sessionId: session.sessionId, running: session.running, updatedAt: session.updatedAt,
          ...(session.title === undefined ? {} : { title: session.title }),
          ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
        })),
      })
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'summary failed' }, 502)
    }
  })

  register(FORWARD_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const deviceId = stringOf(body.deviceId)
    const path = stringOf(body.path)
    const method = stringOf(body.method) ?? 'GET'
    if (deviceId === undefined || path === undefined) return json({ error: 'deviceId and path are required' }, 400)
    if (runtime.store.trustedById(deviceId) === undefined) return json({ error: 'device is not paired' }, 403)
    if (runtime.endpoint === undefined || runtime.bridge === undefined) return json({ error: 'peer endpoint is not enabled' }, 409)
    if (!runtime.endpoint.isConnected(deviceId)) return json({ error: 'peer is not connected' }, 409)
    const headers = headersOf(body.headers)
    if (headers === undefined) return json({ error: 'headers must be a string map' }, 400)
    const payload = typeof body.body === 'string' ? body.body : undefined
    try {
      const result = await runtime.bridge.call(deviceId, path, method, headers, payload)
      const body = new Uint8Array(result.body.byteLength)
      body.set(result.body)
      return new Response(body, { status: result.status, headers: result.headers })
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'forward failed' }, 502)
    }
  })

  register(STREAM_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    if (body === undefined) return json({ error: 'invalid JSON body' }, 400)
    const deviceId = stringOf(body.deviceId)
    const op = stringOf(body.op)
    const streamId = stringOf(body.streamId)
    if (deviceId === undefined || op === undefined || streamId === undefined) {
      return json({ error: 'deviceId, op, and streamId are required' }, 400)
    }
    if (runtime.store.trustedById(deviceId) === undefined) return json({ error: 'device is not paired' }, 403)
    if (runtime.endpoint === undefined || runtime.bridge === undefined) return json({ error: 'peer endpoint is not enabled' }, 409)
    if (!runtime.endpoint.isConnected(deviceId)) return json({ error: 'peer is not connected' }, 409)
    try {
      if (op === 'open') {
        const endpoint = stringOf(body.endpoint)
        if (endpoint === undefined) return json({ error: 'endpoint is required for open' }, 400)
        await runtime.bridge.open(deviceId, endpoint, body.payload, streamId)
        return json({ ok: true })
      }
      if (op === 'next') return json(await runtime.bridge.next(deviceId, streamId))
      if (op === 'cancel') {
        runtime.bridge.cancel(deviceId, streamId)
        return json({ ok: true })
      }
      return json({ error: 'op must be open, next, or cancel' }, 400)
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'stream request failed' }, 502)
    }
  })

  register(PERMISSION_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    const id = body === undefined ? undefined : stringOf(body.id)
    const permission = body === undefined ? undefined : stringOf(body.permission)
    if (id === undefined || (permission !== 'observe' && permission !== 'control')) {
      return json({ error: 'id and permission (observe|control) are required' }, 400)
    }
    try {
      await runtime.store.setPermission(id, permission as PeerPermission)
      return json({ id, permission })
    } catch {
      return json({ error: 'device is not paired' }, 404)
    }
  })

  register(REVOKE_PATH, ['POST'], async request => {
    const body = await bodyOf(request)
    const id = body === undefined ? undefined : stringOf(body.id)
    if (id === undefined) return json({ error: 'id is required' }, 400)
    await runtime.store.revoke(id)
    runtime.clearReconnect(id)
    runtime.candidates.delete(id)
    runtime.endpoint?.disconnect(id)
    runtime.bridge?.handlePeerDown(id)
    return json({ id, revoked: true })
  })

}

function resolveConfig(config: Config): Required<Config> {
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') throw new Error('prism-peer: enabled must be a boolean')
  if (config.discovery !== undefined && typeof config.discovery !== 'boolean') throw new Error('prism-peer: discovery must be a boolean')
  if (config.name !== undefined && (typeof config.name !== 'string' || config.name.length === 0 || config.name.length > 80)) {
    throw new Error('prism-peer: name must be 1..80 characters')
  }
  if (config.port !== undefined && (typeof config.port !== 'number' || !Number.isInteger(config.port) || config.port < 0 || config.port > 65535)) {
    throw new Error('prism-peer: port must be 0..65535')
  }
  if (config.heartbeatMs !== undefined && (typeof config.heartbeatMs !== 'number' || !Number.isInteger(config.heartbeatMs)
    || config.heartbeatMs < 100 || config.heartbeatMs > 3_600_000)) {
    throw new Error('prism-peer: heartbeatMs must be 100..3600000')
  }
  return {
    enabled: config.enabled ?? false,
    discovery: config.discovery ?? true,
    name: config.name ?? 'Prism device',
    port: config.port ?? 0,
    heartbeatMs: config.heartbeatMs ?? 15_000,
  }
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = await request.json()
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed as Record<string, unknown>
  } catch {
    return undefined
  }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 64_000 ? value : undefined
}

function ttlFrom(body: Record<string, unknown>): number | undefined {
  if (body.ttlSeconds === undefined) return 10 * 60_000
  if (typeof body.ttlSeconds !== 'number' || !Number.isInteger(body.ttlSeconds)
    || body.ttlSeconds < 30 || body.ttlSeconds > 3600) return undefined
  return body.ttlSeconds * 1000
}

function candidatesOf(body: Record<string, unknown>): readonly PeerCandidate[] | undefined {
  if (body.candidates === undefined) return []
  const candidates = body.candidates
  if (!Array.isArray(candidates) || candidates.length > 32) return undefined
  const result: PeerCandidate[] = []
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') return undefined
    const host = (candidate as Record<string, unknown>).host
    const port = (candidate as Record<string, unknown>).port
    if (typeof host !== 'string' || host.length === 0 || host.length > 253
      || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return undefined
    result.push({ host, port })
  }
  return result
}

function headersOf(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const headers: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') return undefined
    headers[key] = item
  }
  return headers
}

interface PeerSessionSummary {
  readonly sessionId: string
  readonly title?: string
  readonly running: boolean
  readonly updatedAt: number
  readonly cwd?: string
}

interface ParsedSessionSummary extends PeerSessionSummary {
  readonly agentAvailable: boolean
}

interface ParsedPeerSummary {
  readonly total: number
  readonly running: number
  readonly sessions: readonly ParsedSessionSummary[]
}

function refusalMessage(result: BridgeResponse): string {
  const base = `remote session list failed: HTTP ${result.status}`
  try {
    const parsed: unknown = JSON.parse(Buffer.from(result.body).toString('utf8'))
    if (!isRecord(parsed)) return base
    if (typeof parsed.error === 'string' && parsed.error.length > 0) return `${base}: ${parsed.error}`
    if (isRecord(parsed.error) && typeof parsed.error.message === 'string' && parsed.error.message.length > 0) {
      return `${base}: ${parsed.error.message}`
    }
    if (typeof parsed.message === 'string' && parsed.message.length > 0) return `${base}: ${parsed.message}`
  } catch {
    // A non-JSON refusal body keeps the status-only report.
  }
  return base
}

function parseSummaryResponse(result: BridgeResponse, rpcId: string): ParsedPeerSummary | { error: string } {
  if (result.status < 200 || result.status >= 300) return { error: refusalMessage(result) }
  let envelope: unknown
  try {
    envelope = JSON.parse(Buffer.from(result.body).toString('utf8'))
  } catch {
    return { error: 'remote session list returned invalid JSON' }
  }
  if (!isRecord(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== rpcId || !isRecord(envelope.result)) {
    return { error: 'remote session list returned an invalid response' }
  }
  if (envelope.result.ok !== true) {
    const failure = envelope.result.error
    return { error: isRecord(failure) && typeof failure.message === 'string' ? failure.message : 'remote session list failed' }
  }
  const value = envelope.result.value
  if (!isRecord(value) || !Array.isArray(value.items)) return { error: 'remote session list returned an invalid value' }
  const items: ParsedSessionSummary[] = []
  let running = 0
  for (const item of value.items) {
    if (!isRecord(item)) continue
    if (typeof item.sessionId !== 'string' || typeof item.running !== 'boolean' || typeof item.updatedAt !== 'number') continue
    if (item.blank === true || item.origin === 'subagent') continue
    if (item.running) running += 1
    const projections = isRecord(item.projections) && isRecord(item.projections.values) ? item.projections.values : undefined
    const title = projections !== undefined && typeof projections.title === 'string' ? projections.title : undefined
    const cwd = typeof item.cwd === 'string' ? item.cwd : undefined
    items.push({
      sessionId: item.sessionId, running: item.running, updatedAt: item.updatedAt,
      agentAvailable: item.agentAvailable === true,
      ...(title === undefined ? {} : { title }),
      ...(cwd === undefined ? {} : { cwd }),
    })
  }
  items.sort((left, right) => right.updatedAt - left.updatedAt)
  return { total: items.length, running, sessions: items.slice(0, 12) }
}

async function sessionHasPendingApproval(bridge: PeerBridge, deviceId: string, sessionId: string): Promise<boolean> {
  try {
    const rpcId = randomBytes(12).toString('base64url')
    const response = await bridge.call(
      deviceId, '/api/session/state', 'POST', { 'content-type': 'application/json' },
      JSON.stringify({
        type: 'client-request', rpcId,
        method: 'session/state', payload: { args: { request: { sessionId } } },
      }),
      SUMMARY_TIMEOUT_MS,
    )
    if (response.status < 200 || response.status >= 300) return false
    const envelope: unknown = JSON.parse(Buffer.from(response.body).toString('utf8'))
    if (!isRecord(envelope) || envelope.rpcId !== rpcId || !isRecord(envelope.result) || envelope.result.ok !== true) return false
    const value = envelope.result.value
    return isRecord(value) && Array.isArray(value.pendingInput) && value.pendingInput.includes('approval')
  } catch {
    // Pending-approval counts are advisory; a failed read reports zero.
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

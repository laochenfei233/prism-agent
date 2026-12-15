/**
 * Prism Peer Host plugin: device identity, LAN discovery, signed pairing,
 * authenticated UDP links, and the local JSON routes that manage them.
 * DSH work routing over these links is not part of this layer.
 *
 * @module @prism/prism-peer
 */
import { join } from 'node:path'
import { DiscoveryService, type DiscoveredDevice } from './discovery.ts'
import { IdentityStore, publicKeyOf } from './identity.ts'
import { createAccept, createInvite, PairingStore, pairingCode, readAccept, readInvite } from './pairing.ts'
import { PeerEndpoint } from './transport.ts'
import type { DeviceIdentity, PeerCandidate, PeerPermission } from './types.ts'

export { createInvite, readInvite, createAccept, readAccept, pairingCode, PairingStore, normalizeCandidates } from './pairing.ts'
export { generateIdentity, fingerprint, IdentityStore } from './identity.ts'
export { PeerEndpoint } from './transport.ts'
export { DiscoveryService, DISCOVERY_GROUP, DISCOVERY_PORT } from './discovery.ts'
export type * from './types.ts'

export const name = 'prism-peer'
export const inject = ['connection', 'dshHomePath']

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
}

const STATUS_PATH = '/api/peer/status'
const INVITE_PATH = '/api/peer/invite'
const ACCEPT_PATH = '/api/peer/accept'
const CONFIRM_PATH = '/api/peer/confirm'
const COMPLETE_PATH = '/api/peer/complete'
const PERMISSION_PATH = '/api/peer/permission'
const REVOKE_PATH = '/api/peer/revoke'
const DISCOVERED_PATH = '/api/peer/discovered'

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
  readonly store: PairingStore
  readonly identityStore: IdentityStore
  readonly pending = new Map<string, PendingAccept>()

  constructor(home: string) {
    this.identityStore = new IdentityStore(join(home, 'prism-peer', 'identity.json'))
    this.store = new PairingStore(join(home, 'prism-peer', 'pairing.json'))
  }

  async start(config: Required<Pick<Config, 'name' | 'port' | 'discovery'>>): Promise<void> {
    await this.store.load()
    const identity = await this.identityStore.loadOrCreate(config.name)
    const endpoint = new PeerEndpoint(identity, id => this.store.trustedById(id)?.key, () => undefined)
    await endpoint.listen(config.port, '0.0.0.0')
    this.identity = identity
    this.endpoint = endpoint
    if (config.discovery) {
      const discovery = new DiscoveryService(identity, endpoint.port, device => { void this.onDiscovered(device) })
      await discovery.start()
      this.discovery = discovery
    }
  }

  async onDiscovered(device: DiscoveredDevice): Promise<void> {
    const record = this.store.trustedById(device.id)
    if (record === undefined || this.endpoint?.isConnected(device.id) === true) return
    try {
      await this.endpoint?.connect(record.key, [{ host: device.host, port: device.port }])
    } catch {
      // Discovery is best-effort; the device list still shows the peer.
    }
  }

  status() {
    return {
      enabled: this.endpoint !== undefined,
      error: this.startupError,
      identity: this.identity === undefined ? undefined : publicKeyOf(this.identity),
      port: this.endpoint?.port ?? null,
      devices: this.store.devices(),
      discovered: this.discovery?.devices() ?? [],
    }
  }

  dispose(): void {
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
  const runtime = new PeerRuntime(home)

  ctx.effect(() => () => runtime.dispose(), 'prism-peer: runtime')

  if (resolved.enabled) {
    // Activation starts asynchronous work; routes answer "starting" until it
    // completes, and a failed start stays visible in the status route.
    void runtime.start({
      name: resolved.name, port: resolved.port, discovery: resolved.discovery,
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
    return json({ peer, permission: 'observe' })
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
    runtime.endpoint?.disconnect(id)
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
  return {
    enabled: config.enabled ?? false,
    discovery: config.discovery ?? true,
    name: config.name ?? 'Prism device',
    port: config.port ?? 0,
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

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

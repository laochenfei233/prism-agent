/**
 * Permission-gated DSH bridge over PeerEndpoint. The local side forwards a
 * viewer's RPC/stream requests; the remote side checks the sender's granted
 * permission before dispatching through Connection and Typert Gateway.
 */
import { randomBytes } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type { PeerEndpoint } from './transport.ts'
import type { PeerPermission } from './types.ts'

/** Structural view of one Connection Peer; the Host service owns its lifetime. */
export interface PeerScopeLike {
  dispose?: () => Promise<void> | void
}

/** Structural view of the Host Connection methods used by the bridge. */
export interface ConnectionBridgeLike {
  createSharedFetchHandler(channel: '/api'): {
    fetch(request: Request, peer: PeerScopeLike): Promise<Response>
  }
  createPeer(options: { principal: Record<string, unknown>; interactions?: 'answer' | 'none' }): PeerScopeLike
}

/** Structural view of the Gateway stream dispatcher. */
export interface GatewayBridgeLike {
  wireStream: {
    open(
      endpoint: string,
      payload: unknown,
      uplink: AsyncIterable<unknown>,
      peer: PeerScopeLike,
      signal: AbortSignal,
    ): Promise<AsyncIterable<unknown>>
  }
}

/** One unary peer response after it has crossed the wire. */
export interface BridgeResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

/** One stream item fetched from the remote Host. */
export interface FrameResult {
  readonly done?: boolean
  readonly value?: unknown
  readonly pending?: boolean
  readonly error?: string
}

/** Endpoint actions a paired read-only device may invoke. */
const OBSERVE_ACTIONS = new Set<string>([
  'commands/list',
  'llm/listConfigurableProviders',
  'llm/listProviders',
  'session/canOpenWorkspacePath',
  'session/control',
  'session/list',
  'session/modelCatalog',
  'session/attachment',
  'session/events',
  'session/follow',
  'session/observeEvent',
  'session/observeProjections',
  'session/observeState',
  'session/page',
  'session/projections',
  'session/state',
  'session/wait',
  'sessionReferenceResolver/candidates',
  'workspace/follow',
  'workspace/list',
  'workspace/read',
  'fileReferences/list',
  'goals/get',
  'job/list',
  'job/follow',
  'skills/list',
  'toolResults/watch',
  'pluginEvents/follow',
  'remoteAccess/follow',
  'permissionPresets/catalog',
  'web/listProviders',
  '$events',
  'event:api-session/activity',
  'event:api-session/added',
  'event:api-session/error',
  'event:api-session/removed',
  'event:api-session/status',
])

/** Endpoint actions an explicitly granted controlling device may invoke. */
const CONTROL_ACTIONS = new Set<string>([
  ...OBSERVE_ACTIONS,
  'session/prompt',
  'session/cancel',
  '$events/result',
  'userQuestions/answer',
  'userQuestions/attachWait',
  'fileUploads/upload',
])

/** Whether a role may invoke the endpoint. */
export function isAllowed(permission: PeerPermission, endpoint: string): boolean {
  return permission === 'control' ? CONTROL_ACTIONS.has(endpoint) : OBSERVE_ACTIONS.has(endpoint)
}

/** Permission-gated bridge shared by both sides of one Host runtime. */
export function isConnectionBridgeLike(value: unknown): value is ConnectionBridgeLike {
  if (!isRecord(value)) return false
  return typeof value.createSharedFetchHandler === 'function' && typeof value.createPeer === 'function'
}

/** Structural check for the optional Gateway stream service. */
export function isGatewayBridgeLike(value: unknown): value is GatewayBridgeLike {
  if (!isRecord(value) || !isRecord(value.wireStream)) return false
  return typeof value.wireStream.open === 'function'
}

/** Permission-gated bridge shared by both sides of one Host runtime. */
export class PeerBridge {
  #pendingCalls = new Map<string, { peerId: string; resolve: (value: BridgeResponse) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  #pendingOpens = new Map<string, { peerId: string; resolve: (value: { ok: boolean; error?: string }) => void; timer: ReturnType<typeof setTimeout> }>()
  #pendingNexts = new Map<string, { peerId: string; resolve: (value: FrameResult) => void; timer: ReturnType<typeof setTimeout> }>()
  #streams = new Map<string, RemoteStreamState>()
  #eventClients = new Map<string, { peer: PeerScopeLike; streamId: string }>()

  constructor(
    private readonly endpoint: PeerEndpoint,
    private readonly connection: ConnectionBridgeLike | undefined,
    private readonly gateway: GatewayBridgeLike | undefined,
    private readonly permissionOf: (peerId: string) => PeerPermission | undefined,
  ) {}

  /** Handle one authenticated application message from a peer. */
  handleMessage(peerId: string, data: Uint8Array): void {
    let value: unknown
    try {
      value = JSON.parse(Buffer.from(data).toString('utf8'))
    } catch {
      return
    }
    if (!isRecord(value) || value.v !== 1 || typeof value.t !== 'string') return
    switch (value.t) {
      case 'call': void this.#receiveCall(peerId, value); break
      case 'call-result': this.#receiveCallResult(value); break
      case 'stream-open': void this.#receiveStreamOpen(peerId, value); break
      case 'stream-open-result': this.#receiveStreamOpenResult(value); break
      case 'stream-next': void this.#receiveStreamNext(peerId, value); break
      case 'stream-next-result': this.#receiveStreamNextResult(value); break
      case 'stream-cancel': this.#receiveStreamCancel(peerId, value); break
      default: break
    }
  }

  /** Forward one unary API call to a connected peer. */
  async call(deviceId: string, path: string, method: string, headers: Readonly<Record<string, string>>, body: string | undefined, timeoutMs = 60_000): Promise<BridgeResponse> {
    this.#requireConnected(deviceId)
    const id = randomBytes(12).toString('base64url')
    return await new Promise<BridgeResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingCalls.delete(id)
        reject(new Error('prism-peer: call outcome is unknown'))
      }, timeoutMs)
      this.#pendingCalls.set(id, { peerId: deviceId, resolve, reject, timer })
      this.#send(deviceId, { v: 1, t: 'call', id, path, method, headers, ...(body === undefined ? {} : { body }) }).catch(error => {
        clearTimeout(timer)
        this.#pendingCalls.delete(id)
        reject(error)
      })
    })
  }

  /** Open one remote Gateway stream and return its local stream id. */
  async open(deviceId: string, endpoint: string, payload: unknown, streamId?: string, timeoutMs = 30_000): Promise<string> {
    this.#requireConnected(deviceId)
    const streamIdFinal = streamId ?? randomBytes(12).toString('base64url')
    const id = randomBytes(12).toString('base64url')
    const result = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingOpens.delete(id)
        reject(new Error('prism-peer: stream open outcome is unknown'))
      }, timeoutMs)
      this.#pendingOpens.set(id, { peerId: deviceId, resolve, timer })
      this.#send(deviceId, { v: 1, t: 'stream-open', id, streamId: streamIdFinal, endpoint, payload }).catch(error => {
        clearTimeout(timer)
        this.#pendingOpens.delete(id)
        reject(error)
      })
    })
    if (!result.ok) throw new Error(result.error ?? 'prism-peer: stream open failed')
    return streamIdFinal
  }

  /** Read one item from a remotely opened stream. */
  async next(deviceId: string, streamId: string, timeoutMs = 30_000): Promise<FrameResult> {
    this.#requireConnected(deviceId)
    const id = randomBytes(12).toString('base64url')
    return await new Promise<FrameResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingNexts.delete(id)
        reject(new Error('prism-peer: stream read outcome is unknown'))
      }, timeoutMs)
      this.#pendingNexts.set(id, { peerId: deviceId, resolve, timer })
      this.#send(deviceId, { v: 1, t: 'stream-next', id, streamId }).catch(error => {
        clearTimeout(timer)
        this.#pendingNexts.delete(id)
        reject(error)
      })
    })
  }

  /** Cancel and forget one remote stream. */
  cancel(deviceId: string, streamId: string): void {
    this.#send(deviceId, { v: 1, t: 'stream-cancel', streamId }).catch(() => undefined)
  }

  /** Fail outstanding work tied to a peer whose transport session ended. */
  handlePeerDown(peerId: string): void {
    const unknown = 'prism-peer: peer disconnected; outcome is unknown'
    for (const [id, pending] of this.#pendingCalls) {
      if (pending.peerId !== peerId) continue
      clearTimeout(pending.timer)
      this.#pendingCalls.delete(id)
      pending.reject(new Error(unknown))
    }
    for (const [id, pending] of this.#pendingOpens) {
      if (pending.peerId !== peerId) continue
      clearTimeout(pending.timer)
      this.#pendingOpens.delete(id)
      pending.resolve({ ok: false, error: unknown })
    }
    for (const [id, pending] of this.#pendingNexts) {
      if (pending.peerId !== peerId) continue
      clearTimeout(pending.timer)
      this.#pendingNexts.delete(id)
      pending.resolve({ error: unknown })
    }
    for (const [streamId, stream] of [...this.#streams]) {
      if (stream.peerId !== peerId) continue
      this.#forgetStream(streamId, stream)
      stream.abort.abort()
      void stream.peer.dispose?.()
    }
  }

  /** Reject outstanding requests and cancel every remote stream. */
  dispose(): void {
    for (const pending of this.#pendingCalls.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('prism-peer: bridge closed'))
    }
    for (const pending of this.#pendingOpens.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: 'prism-peer: bridge closed' })
    }
    for (const pending of this.#pendingNexts.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ error: 'prism-peer: bridge closed' })
    }
    this.#pendingCalls.clear()
    this.#pendingOpens.clear()
    this.#pendingNexts.clear()
    for (const stream of this.#streams.values()) {
      stream.abort.abort()
      void stream.peer.dispose?.()
    }
    this.#streams.clear()
    this.#eventClients.clear()
  }

  #requireConnected(deviceId: string): void {
    if (!this.endpoint.isConnected(deviceId)) throw new Error('prism-peer: peer is not connected')
  }

  #send(peerId: string, message: object): Promise<void> {
    return this.endpoint.send(peerId, Buffer.from(JSON.stringify(message), 'utf8'))
  }

  async #receiveCall(peerId: string, message: Record<string, unknown>): Promise<void> {
    const id = typeof message.id === 'string' ? message.id : undefined
    if (id === undefined) return
    const permission = this.permissionOf(peerId)
    const path = typeof message.path === 'string' ? message.path : undefined
    const method = typeof message.method === 'string' ? message.method.toUpperCase() : 'GET'
    const endpoint = path === undefined ? undefined : endpointOfPath(path)
    if (permission === undefined) return this.#sendCallError(peerId, id, 403, 'device is not paired')
    if (endpoint === undefined || !isAllowed(permission, endpoint)) return this.#sendCallError(peerId, id, 403, 'this action is not permitted')
    if (this.connection === undefined) return this.#sendCallError(peerId, id, 503, 'DSH Connection is unavailable')
    let peer: PeerScopeLike | undefined
    let borrowed = false
    try {
      if (endpoint === '$events/result') {
        const result = parseEventClientId(message.body)
        const existing = result === undefined ? undefined : this.#eventClients.get(result)
        if (existing !== undefined) {
          peer = existing.peer
          borrowed = true
        }
      }
      peer ??= this.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' })
      const handler = this.connection.createSharedFetchHandler('/api')
      const headers = new Headers()
      if (isRecord(message.headers)) {
        for (const [key, value] of Object.entries(message.headers)) {
          if (typeof value === 'string' && !FORBIDDEN_REQUEST_HEADERS.has(key.toLowerCase())) headers.set(key, value)
        }
      }
      const body = typeof message.body === 'string' ? message.body : undefined
      const request = new Request(`http://prism-peer.local${path}`, {
        method,
        headers,
        ...(body === undefined || method === 'GET' || method === 'HEAD' ? {} : { body }),
      })
      const response = await handler.fetch(request, peer)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const responseHeaders: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') responseHeaders[key] = value
      })
      await this.#send(peerId, {
        v: 1, t: 'call-result', id, status: response.status, headers: responseHeaders,
        body: Buffer.from(bytes).toString('base64'),
      })
    } catch (error) {
      await this.#sendCallError(peerId, id, 502, errorMessage(error))
    } finally {
      if (!borrowed) await peer?.dispose?.()
    }
  }

  async #sendCallError(peerId: string, id: string, status: number, error: string): Promise<void> {
    try {
      await this.#send(peerId, {
        v: 1, t: 'call-result', id, status, headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ error }), 'utf8').toString('base64'),
      })
    } catch {
      // The peer is gone; the local caller times out and reports an unknown outcome.
    }
  }

  #receiveCallResult(message: Record<string, unknown>): void {
    const id = typeof message.id === 'string' ? message.id : undefined
    if (id === undefined) return
    const pending = this.#pendingCalls.get(id)
    if (pending === undefined) return
    if (typeof message.status !== 'number' || !Number.isInteger(message.status) || typeof message.body !== 'string') return
    const headers: Record<string, string> = {}
    if (isRecord(message.headers)) {
      for (const [key, value] of Object.entries(message.headers)) if (typeof value === 'string') headers[key] = value
    }
    clearTimeout(pending.timer)
    this.#pendingCalls.delete(id)
    pending.resolve({
      status: message.status,
      headers,
      body: new Uint8Array(Buffer.from(message.body, 'base64')),
    })
  }

  async #receiveStreamOpen(peerId: string, message: Record<string, unknown>): Promise<void> {
    const id = typeof message.id === 'string' ? message.id : undefined
    const streamId = typeof message.streamId === 'string' ? message.streamId : undefined
    const endpoint = typeof message.endpoint === 'string' ? message.endpoint : undefined
    if (id === undefined || streamId === undefined || endpoint === undefined) return
    const permission = this.permissionOf(peerId)
    if (permission === undefined) return this.#sendOpenResult(peerId, id, { ok: false, error: 'device is not paired' })
    if (!isAllowed(permission, endpoint)) return this.#sendOpenResult(peerId, id, { ok: false, error: 'this stream is not permitted' })
    if (this.connection === undefined || this.gateway === undefined) {
      return this.#sendOpenResult(peerId, id, { ok: false, error: 'DSH gateway is unavailable' })
    }
    let peer: PeerScopeLike | undefined
    try {
      peer = this.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' })
      const streamPeer = peer
      const abort = new AbortController()
      const iterable = await this.gateway.wireStream.open(
        endpoint, message.payload, emptyIterable(), peer, abort.signal,
      )
      let iterator = iterable[Symbol.asyncIterator]()
      if (endpoint === '$events') {
        const source = iterator
        const streamIdOwned = streamId
        iterator = {
          next: async (): Promise<IteratorResult<unknown>> => {
            for (;;) {
              const item = await source.next()
              if (item.done === true || !isRecord(item.value)) return item
              if (item.value.type === 'ready' && typeof item.value.clientId === 'string') {
                this.#eventClients.set(item.value.clientId, { peer: streamPeer, streamId: streamIdOwned })
                return item
              }
              if (permission === 'observe' && item.value.type === 'waterfall' && typeof item.value.eventId === 'string') {
                const clientId = [...this.#eventClients.entries()].find(([, value]) => value.streamId === streamIdOwned)?.[0]
                if (clientId !== undefined) await this.#answerEventNext(streamPeer, clientId, item.value.eventId)
                continue
              }
              return item
            }
          },
          return: (value?: unknown) => source.return?.(value) ?? Promise.resolve({ done: true, value }),
          throw: (error?: unknown) => source.throw?.(error) ?? Promise.reject(error),
        }
      }
      this.#streams.set(streamId, { peerId, iterator, abort, peer: streamPeer, pendingNext: undefined })
      await this.#sendOpenResult(peerId, id, { ok: true })
    } catch (error) {
      await peer?.dispose?.()
      await this.#sendOpenResult(peerId, id, { ok: false, error: errorMessage(error) })
    }
  }

  async #sendOpenResult(peerId: string, id: string, result: { ok: boolean; error?: string }): Promise<void> {
    try {
      await this.#send(peerId, { v: 1, t: 'stream-open-result', id, ...result })
    } catch {
      // The requester will time out.
    }
  }

  #receiveStreamOpenResult(message: Record<string, unknown>): void {
    const id = typeof message.id === 'string' ? message.id : undefined
    if (id === undefined) return
    const pending = this.#pendingOpens.get(id)
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.#pendingOpens.delete(id)
    pending.resolve({ ok: message.ok === true, ...(typeof message.error === 'string' ? { error: message.error } : {}) })
  }

  async #answerEventNext(peer: PeerScopeLike, clientId: string, eventId: string): Promise<void> {
    if (this.connection === undefined) return
    const rpcId = randomBytes(12).toString('base64url')
    const body = JSON.stringify({
      type: 'client-request', rpcId, method: '$events/result',
      payload: { clientId, eventId, outcome: { kind: 'next' } },
    })
    try {
      const handler = this.connection.createSharedFetchHandler('/api')
      await handler.fetch(new Request('http://prism-peer.local/api/$events/result', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      }), peer)
    } catch {
      // The event may already have been cancelled; the Host settles it itself.
    }
  }

  async #receiveStreamNext(peerId: string, message: Record<string, unknown>): Promise<void> {
    const id = typeof message.id === 'string' ? message.id : undefined
    const streamId = typeof message.streamId === 'string' ? message.streamId : undefined
    if (id === undefined || streamId === undefined) return
    const stream = this.#streams.get(streamId)
    if (stream === undefined || stream.peerId !== peerId) {
      await this.#sendNextResult(peerId, id, { error: 'stream is not open' })
      return
    }
    try {
      if (stream.pendingNext === undefined) stream.pendingNext = stream.iterator.next()
      const pending = stream.pendingNext
      const outcome = await Promise.race([
        pending.then(value => ({ kind: 'value' as const, value })),
        new Promise<{ kind: 'pending' }>(resolve => setTimeout(() => resolve({ kind: 'pending' }), 15_000)),
      ])
      if (outcome.kind === 'pending') {
        await this.#sendNextResult(peerId, id, { pending: true })
        return
      }
      stream.pendingNext = undefined
      if (outcome.value.done === true) {
        this.#forgetStream(streamId, stream)
        stream.abort.abort()
        await stream.peer.dispose?.()
        await this.#sendNextResult(peerId, id, { done: true })
        return
      }
      await this.#sendNextResult(peerId, id, { value: outcome.value.value })
    } catch (error) {
      this.#forgetStream(streamId, stream)
      stream.abort.abort()
      await stream.peer.dispose?.()
      await this.#sendNextResult(peerId, id, { error: errorMessage(error) })
    }
  }

  async #sendNextResult(peerId: string, id: string, result: FrameResult): Promise<void> {
    try {
      await this.#send(peerId, { v: 1, t: 'stream-next-result', id, ...result })
    } catch {
      // The local side will retry or cancel.
    }
  }

  #receiveStreamNextResult(message: Record<string, unknown>): void {
    const id = typeof message.id === 'string' ? message.id : undefined
    if (id === undefined) return
    const pending = this.#pendingNexts.get(id)
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.#pendingNexts.delete(id)
    const result: FrameResult = {
      ...(message.done === true ? { done: true } : {}),
      ...(message.pending === true ? { pending: true } : {}),
      ...(typeof message.error === 'string' ? { error: message.error } : {}),
      ...(Object.hasOwn(message, 'value') ? { value: message.value } : {}),
    }
    pending.resolve(result)
  }

  #receiveStreamCancel(peerId: string, message: Record<string, unknown>): void {
    const streamId = typeof message.streamId === 'string' ? message.streamId : undefined
    if (streamId === undefined) return
    const stream = this.#streams.get(streamId)
    if (stream === undefined || stream.peerId !== peerId) return
    this.#forgetStream(streamId, stream)
    stream.abort.abort()
    void stream.peer.dispose?.()
  }

  #forgetStream(streamId: string, stream: RemoteStreamState): void {
    this.#streams.delete(streamId)
    for (const [clientId, value] of this.#eventClients) {
      if (value.streamId === streamId && value.peer === stream.peer) this.#eventClients.delete(clientId)
    }
  }
}

interface RemoteStreamState {
  readonly peerId: string
  readonly iterator: AsyncIterator<unknown>
  readonly abort: AbortController
  readonly peer: PeerScopeLike
  pendingNext: Promise<IteratorResult<unknown>> | undefined
}

function parseEventClientId(body: unknown): string | undefined {
  if (typeof body !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(body)
    if (!isRecord(parsed) || parsed.type !== 'client-request' || !isRecord(parsed.payload)) return undefined
    return typeof parsed.payload.clientId === 'string' ? parsed.payload.clientId : undefined
  } catch {
    return undefined
  }
}

async function* emptyIterable(): AsyncGenerator<never> {
  // No Client uplink is carried in this vertical slice.
}

const FORBIDDEN_REQUEST_HEADERS = new Set(['cookie', 'authorization', 'host', 'origin', 'content-length', 'connection', 'transfer-encoding'])

function endpointOfPath(path: string): string | undefined {
  let pathname: string
  try {
    const url = new URL(path, 'http://prism-peer.local')
    if (url.origin !== 'http://prism-peer.local') return undefined
    pathname = url.pathname
  } catch {
    return undefined
  }
  if (!pathname.startsWith('/api/')) return undefined
  const endpoint = pathname.slice('/api/'.length)
  if (endpoint === '$events/result' || endpoint === '$events') return endpoint
  return /^[A-Za-z0-9_$.-]+\/[A-Za-z0-9_$.-]+$/.test(endpoint) ? endpoint : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'peer request failed'
}

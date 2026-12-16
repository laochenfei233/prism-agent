/**
 * Authenticated, encrypted peer messages over UDP. The handshake binds fresh
 * X25519 ephemeral keys to the pinned Ed25519 device keys; application
 * messages are fragmented, acknowledged, and de-duplicated by message id.
 */
import {
  createCipheriv, createDecipheriv, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes, type KeyObject,
} from 'node:crypto'
import { createSocket } from 'node:dgram'
import { canonicalJson } from './canonical.ts'
import { signMessage, verifyMessage } from './identity.ts'
import type { DeviceIdentity, DevicePublicKey, PeerCandidate } from './types.ts'

const MAX_FRAME = 64_000
const MAX_MESSAGE = 8 * 1024 * 1024
const CHUNK = 1000
const MAX_CHUNKS = Math.ceil(MAX_MESSAGE / CHUNK)
const REPLAY_WINDOW = 64
const MAX_COMPLETED = 1024

/** Minimal datagram socket used by the endpoint; tests can supply a virtual network. */
export interface PeerSocket {
  onMessage(listener: (message: Buffer, remote: { address: string; port: number }) => void): void
  onError(listener: (error: Error) => void): void
  bind(port: number, host: string): Promise<number>
  send(data: Buffer, port: number, host: string, callback?: (error: Error | null) => void): void
  close(): void
}

/** Why an established peer session ended. */
export type PeerDownReason = 'down' | 'replaced'

/** Optional datagram socket factory. */
export interface PeerEndpointOptions {
  createSocket?: () => PeerSocket
  /** Heartbeat interval in milliseconds; 0 disables heartbeat and liveness checks. */
  heartbeatMs?: number
  /** Called once an established peer stops responding or its session is replaced. */
  onPeerDown?: (peerId: string, reason: PeerDownReason) => void
}

/** A verified peering endpoint: one UDP socket multiplexing trusted peers. */
export class PeerEndpoint {
  #socket: PeerSocket | undefined
  #createSocket: () => PeerSocket
  #port = 0
  #channels = new Map<string, Channel>()
  #pending = new Map<string, PendingSend>()
  #heartbeatMs: number
  #heartbeatTimer: ReturnType<typeof setInterval> | undefined
  #onPeerDown: ((peerId: string, reason: PeerDownReason) => void) | undefined

  constructor(
    private readonly identity: DeviceIdentity,
    private readonly trusted: (id: string) => DevicePublicKey | undefined,
    private readonly onMessage: (peerId: string, data: Uint8Array) => void,
    private readonly onError?: (error: Error) => void,
    options: PeerEndpointOptions = {},
  ) {
    this.#createSocket = options.createSocket ?? createUdpSocket
    const heartbeatMs = options.heartbeatMs ?? 15_000
    this.#heartbeatMs = Number.isFinite(heartbeatMs) && heartbeatMs > 0 ? heartbeatMs : 0
    this.#onPeerDown = options.onPeerDown
  }

  /** Bind to a UDP port and return the actual port. */
  async listen(port = 0, host = '127.0.0.1'): Promise<number> {
    if (this.#socket !== undefined) return this.#port
    const socket = this.#createSocket()
    socket.onMessage((message, remote) => this.#receive(message, remote))
    socket.onError(error => this.onError?.(error))
    this.#port = await socket.bind(port, host)
    this.#socket = socket
    if (this.#heartbeatMs > 0) {
      const timer = setInterval(() => this.#heartbeat(), this.#heartbeatMs)
      timer.unref?.()
      this.#heartbeatTimer = timer
    }
    return this.#port
  }

  /** Local listening port. */
  get port(): number { return this.#port }

  /** Connect to a trusted device using the supplied candidates. */
  async connect(peer: DevicePublicKey, candidates: readonly PeerCandidate[], timeoutMs = 6_000): Promise<void> {
    const socket = this.#socket
    if (socket === undefined) throw new Error('prism-peer: endpoint is not listening')
    if (candidates.length === 0) throw new Error('prism-peer: no candidates to probe')
    const key = this.trusted(peer.id)
    if (key === undefined || key.signingKey !== peer.signingKey || key.encryptionKey !== peer.encryptionKey) {
      throw new Error('prism-peer: device is not trusted')
    }
    if (this.#channels.has(peer.id)) {
      this.#dropChannel(peer.id, 'prism-peer: session was replaced; outcome is unknown', 'replaced')
    }
    const session = randomBytes(18).toString('base64url')
    const ephemeral = generateKeyPairSync('x25519')
    const ephemeralPublicKey = publicDer(ephemeral.publicKey)
    const channel: Channel = {
      peerId: peer.id, peerKey: key, session, socket, ephemeral, ephemeralPublicKey, role: 'initiator',
      established: false, sendCounter: 0, receiveMax: -1, received: new Set(),
      reassembly: new Map(), completed: new Set(), completedOrder: [], lastSeen: Date.now(),
    }
    this.#channels.set(peer.id, channel)
    const body = Buffer.from(JSON.stringify({
      t: 'h', s: session, f: this.identity.id, o: peer.id, e: ephemeralPublicKey,
      g: signMessage(this.identity, handshakeText('hello', session, this.identity.id, peer.id, ephemeralPublicKey)),
    }), 'utf8')
    const attempts = Math.ceil(timeoutMs / 250)
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      for (const candidate of candidates) socket.send(body, candidate.port, candidate.host, (error) => {
        if (error !== null) this.onError?.(error)
      })
      await wait(250)
      // An incoming hello can win a simultaneous-connect tie and replace our
      // initiator channel with an established responder channel.
      if (this.isConnected(peer.id)) return
    }
    if (this.#channels.get(peer.id) === channel) this.#channels.delete(peer.id)
    throw new Error('prism-peer: peer did not complete the handshake')
  }

  /** Whether a peer currently has an authenticated session. */
  isConnected(peerId: string): boolean {
    return this.#channels.get(peerId)?.established === true
  }

  /** Drop a peer session and fail its in-flight sends. */
  disconnect(peerId: string): void {
    this.#dropChannel(peerId, 'prism-peer: peer was disconnected')
  }

  /** Send one application message; resolves after the authenticated peer acknowledges it. */
  send(peerId: string, data: Uint8Array): Promise<void> {
    const channel = this.#channels.get(peerId)
    if (channel === undefined || !channel.established) return Promise.reject(new Error('prism-peer: peer is not connected'))
    if (data.byteLength === 0 || data.byteLength > MAX_MESSAGE) return Promise.reject(new Error('prism-peer: message size is out of range'))
    const id = randomBytes(12).toString('base64url')
    const chunks: Buffer[] = []
    for (let offset = 0; offset < data.byteLength; offset += CHUNK) chunks.push(Buffer.from(data.subarray(offset, offset + CHUNK)))
    return new Promise<void>((resolve, reject) => {
      const pending: PendingSend = {
        id, peerId, chunks, attempts: 0, timer: undefined, resolve, reject,
      }
      this.#pending.set(id, pending)
      this.#sendChunks(channel, pending)
      pending.timer = setInterval(() => {
        const current = this.#channels.get(peerId)
        if (current !== channel || !current.established) {
          clearInterval(pending.timer)
          this.#pending.delete(id)
          reject(new Error('prism-peer: message outcome is unknown'))
          return
        }
        if (pending.attempts >= 5) {
          clearInterval(pending.timer)
          this.#pending.delete(id)
          reject(new Error('prism-peer: message outcome is unknown'))
          return
        }
        pending.attempts += 1
        this.#sendChunks(channel, pending)
      }, 300)
    })
  }

  /** Close the socket and fail outstanding sends. */
  dispose(): void {
    if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer)
    this.#heartbeatTimer = undefined
    for (const pending of this.#pending.values()) {
      if (pending.timer !== undefined) clearInterval(pending.timer)
      pending.reject(new Error('prism-peer: endpoint closed'))
    }
    this.#pending.clear()
    this.#channels.clear()
    this.#socket?.close()
    this.#socket = undefined
  }

  #heartbeat(): void {
    const now = Date.now()
    for (const [peerId, channel] of [...this.#channels]) {
      if (!channel.established) continue
      if (now - channel.lastSeen > this.#heartbeatMs * 3) {
        this.#dropChannel(peerId, 'prism-peer: peer stopped responding; outcome is unknown', 'down')
        continue
      }
      this.#sendEncrypted(channel, { t: 'p' })
    }
  }

  #dropChannel(peerId: string, message: string, notify?: PeerDownReason): void {
    this.#channels.delete(peerId)
    for (const [id, pending] of this.#pending) {
      if (pending.peerId !== peerId) continue
      if (pending.timer !== undefined) clearInterval(pending.timer)
      this.#pending.delete(id)
      pending.reject(new Error(message))
    }
    if (notify !== undefined) this.#onPeerDown?.(peerId, notify)
  }

  #sendChunks(channel: Channel, pending: PendingSend): void {
    for (const [index, chunk] of pending.chunks.entries()) {
      if (!this.#sendEncrypted(channel, {
        t: 'm', i: pending.id, q: index, c: pending.chunks.length, b: chunk.toString('base64url'),
      })) return
    }
  }

  #sendEncrypted(channel: Channel, payload: object): boolean {
    if (channel.key === undefined || channel.remote === undefined) return false
    const counter = channel.sendCounter++
    const ciphertext = encrypt(channel, counter, Buffer.from(JSON.stringify(payload), 'utf8'))
    const bytes = Buffer.from(JSON.stringify({
      t: 'd', s: channel.session, f: this.identity.id, n: counter, x: ciphertext.toString('base64url'),
    }), 'utf8')
    channel.socket.send(bytes, channel.remote.port, channel.remote.host, (error) => {
      if (error !== null) this.onError?.(error)
    })
    return true
  }

  #receive(message: Buffer, remote: { address: string; port: number }): void {
    if (message.byteLength > MAX_FRAME) return
    let frame: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(message.toString('utf8'))
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
      frame = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (frame.t === 'h') this.#receiveHello(frame, remote)
    else if (frame.t === 'a') this.#receiveAck(frame, remote)
    else if (frame.t === 'd') this.#receiveData(frame, remote)
  }

  #receiveHello(frame: Record<string, unknown>, remote: { address: string; port: number }): void {
    const socket = this.#socket
    if (socket === undefined || typeof frame.s !== 'string' || typeof frame.f !== 'string'
      || typeof frame.o !== 'string' || typeof frame.e !== 'string' || typeof frame.g !== 'string') return
    if (frame.o !== this.identity.id || !validId(frame.s)) return
    const key = this.trusted(frame.f)
    if (key === undefined || !verifyMessage(key.signingKey, handshakeText('hello', frame.s, frame.f, frame.o, frame.e), frame.g)) return
    const existing = this.#channels.get(frame.f)
    if (existing !== undefined && existing.session === frame.s) {
      if (existing.ackBody !== undefined) {
        existing.remote = { host: remote.address, port: remote.port }
        socket.send(existing.ackBody, remote.port, remote.address)
      }
      return
    }
    if (existing !== undefined && existing.session !== frame.s) {
      // Simultaneous connect: the smaller device id keeps its initiator
      // session, and the larger id yields by adopting the incoming hello.
      // A stale retransmission from the larger peer must not replace an
      // established initiator session; only an idle peer may re-initiate.
      if (existing.role === 'initiator' && frame.f > this.identity.id
        && (this.#heartbeatMs === 0 || !existing.established || Date.now() - existing.lastSeen <= this.#heartbeatMs)) return
      this.#dropChannel(frame.f, 'prism-peer: session was replaced; outcome is unknown', 'replaced')
    }
    const peerEph = parsePublicKey(frame.e)
    if (peerEph === undefined) return
    const ephemeral = generateKeyPairSync('x25519')
    const ephemeralPublicKey = publicDer(ephemeral.publicKey)
    const channel: Channel = {
      peerId: frame.f, peerKey: key, session: frame.s, socket, ephemeral, ephemeralPublicKey, role: 'responder',
      key: deriveKey(ephemeral.privateKey, peerEph, frame.s), established: true, sendCounter: 0,
      receiveMax: -1, received: new Set(), reassembly: new Map(), completed: new Set(),
      completedOrder: [], remote: { host: remote.address, port: remote.port }, lastSeen: Date.now(),
    }
    channel.ackBody = Buffer.from(JSON.stringify({
      t: 'a', s: frame.s, f: this.identity.id, o: frame.f, e: ephemeralPublicKey,
      g: signMessage(this.identity, handshakeText('ack', frame.s, this.identity.id, frame.f, ephemeralPublicKey)),
    }), 'utf8')
    this.#channels.set(frame.f, channel)
    socket.send(channel.ackBody, remote.port, remote.address)
  }

  #receiveAck(frame: Record<string, unknown>, remote: { address: string; port: number }): void {
    if (typeof frame.s !== 'string' || typeof frame.f !== 'string' || typeof frame.o !== 'string'
      || typeof frame.e !== 'string' || typeof frame.g !== 'string' || frame.o !== this.identity.id) return
    const channel = this.#channels.get(frame.f)
    if (channel === undefined || channel.session !== frame.s) return
    if (!verifyMessage(channel.peerKey.signingKey, handshakeText('ack', frame.s, frame.f, frame.o, frame.e), frame.g)) return
    channel.remote = { host: remote.address, port: remote.port }
    if (channel.established) return
    const peerEph = parsePublicKey(frame.e)
    if (peerEph === undefined) return
    channel.key = deriveKey(channel.ephemeral.privateKey, peerEph, frame.s)
    channel.established = true
    channel.lastSeen = Date.now()
  }

  #receiveData(frame: Record<string, unknown>, remote: { address: string; port: number }): void {
    if (typeof frame.s !== 'string' || typeof frame.f !== 'string' || typeof frame.n !== 'number'
      || typeof frame.x !== 'string' || !Number.isInteger(frame.n) || frame.n < 0) return
    const channel = this.#channels.get(frame.f)
    if (channel === undefined || channel.key === undefined || channel.session !== frame.s) return
    // Replay prefilter only reads the window; the window advances after
    // successful AEAD authentication so a forged frame cannot poison it.
    if (channel.received.has(frame.n) || frame.n <= channel.receiveMax - REPLAY_WINDOW) return
    let plaintext: Buffer
    try {
      plaintext = decrypt(channel, frame.n, Buffer.from(frame.x, 'base64url'))
    } catch {
      return
    }
    if (!acceptCounter(channel, frame.n)) return
    channel.lastSeen = Date.now()
    channel.remote = { host: remote.address, port: remote.port }
    let payload: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(plaintext.toString('utf8'))
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
      payload = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (payload.t === 'm') this.#receiveChunk(channel, payload)
    else if (payload.t === 'k' && typeof payload.i === 'string') {
      const pending = this.#pending.get(payload.i)
      if (pending !== undefined) {
        if (pending.timer !== undefined) clearInterval(pending.timer)
        this.#pending.delete(payload.i)
        pending.resolve()
      }
    } else if (payload.t === 'p') this.#sendEncrypted(channel, { t: 'q' })
  }

  #receiveChunk(channel: Channel, payload: Record<string, unknown>): void {
    if (typeof payload.i !== 'string' || typeof payload.q !== 'number' || typeof payload.c !== 'number'
      || typeof payload.b !== 'string') return
    if (!Number.isInteger(payload.q) || !Number.isInteger(payload.c) || payload.c < 1 || payload.c > MAX_CHUNKS
      || payload.q < 0 || payload.q >= payload.c) return
    const id = payload.i
    if (channel.completed.has(id)) {
      this.#sendAck(channel, id)
      return
    }
    const cutoff = Date.now() - 30_000
    for (const [key, value] of channel.reassembly) {
      if (value.started < cutoff) channel.reassembly.delete(key)
    }
    if (!channel.reassembly.has(id) && channel.reassembly.size >= 128) return
    let assembly = channel.reassembly.get(id)
    if (assembly === undefined) {
      assembly = { chunks: new Array<Buffer | undefined>(payload.c), count: payload.c, received: 0, started: Date.now() }
      channel.reassembly.set(id, assembly)
    }
    if (assembly.count !== payload.c || assembly.chunks[payload.q] !== undefined) return
    const chunk = Buffer.from(payload.b, 'base64url')
    if (chunk.byteLength > CHUNK) return
    assembly.chunks[payload.q] = chunk
    assembly.received += 1
    if (assembly.received !== assembly.count) return
    const data = Buffer.concat(assembly.chunks.filter((item): item is Buffer => item !== undefined))
    channel.reassembly.delete(id)
    channel.completed.add(id)
    channel.completedOrder.push(id)
    if (channel.completedOrder.length > MAX_COMPLETED) {
      const old = channel.completedOrder.shift()
      if (old !== undefined) channel.completed.delete(old)
    }
    this.#sendAck(channel, id)
    this.onMessage(channel.peerId, data)
  }

  #sendAck(channel: Channel, id: string): void {
    this.#sendEncrypted(channel, { t: 'k', i: id })
  }
}

interface Channel {
  peerId: string
  peerKey: DevicePublicKey
  session: string
  socket: PeerSocket
  ephemeral: { privateKey: KeyObject; publicKey: KeyObject }
  ephemeralPublicKey: string
  role: 'initiator' | 'responder'
  key?: Buffer
  established: boolean
  sendCounter: number
  receiveMax: number
  received: Set<number>
  reassembly: Map<string, { chunks: Array<Buffer | undefined>; count: number; received: number; started: number }>
  completed: Set<string>
  completedOrder: string[]
  remote?: { host: string; port: number }
  ackBody?: Buffer
  lastSeen: number
}

interface PendingSend {
  id: string
  peerId: string
  chunks: Buffer[]
  attempts: number
  timer: ReturnType<typeof setInterval> | undefined
  resolve: () => void
  reject: (error: Error) => void
}

function createUdpSocket(): PeerSocket {
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  return {
    onMessage: listener => { socket.on('message', (message, remote) => listener(message, remote)) },
    onError: listener => { socket.on('error', listener) },
    bind: (port, host) => new Promise<number>((resolve, reject) => {
      const fail = (error: Error): void => { reject(error) }
      socket.once('error', fail)
      socket.bind(port, host, () => {
        socket.off('error', fail)
        resolve(socket.address().port)
      })
    }),
    send: (data, port, host, callback) => { socket.send(data, port, host, callback) },
    close: () => { socket.close() },
  }
}

function validId(value: string): boolean {
  return value.length >= 16 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value)
}

function handshakeText(kind: string, session: string, from: string, to: string, ephemeral: string): string {
  return canonicalJson({ kind: `prism-peer-${kind}-v1`, session, from, to, ephemeral })
}

function associatedData(channel: Channel): string {
  return canonicalJson({ context: 'prism-peer-frame-v1', session: channel.session })
}

function publicDer(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'der' }).toString('base64url')
}

function parsePublicKey(value: string): KeyObject | undefined {
  try {
    return createPublicKey({ key: Buffer.from(value, 'base64url'), format: 'der', type: 'spki' })
  } catch {
    return undefined
  }
}

function deriveKey(privateKey: KeyObject, peer: KeyObject, session: string): Buffer {
  const shared = diffieHellman({ privateKey, publicKey: peer })
  return Buffer.from(hkdfSync('sha256', shared, Buffer.from(session, 'utf8'), Buffer.from('prism-peer/v1', 'utf8'), 32))
}

function nonceFor(counter: number): Buffer {
  const nonce = Buffer.alloc(12)
  nonce.writeBigUInt64BE(BigInt(counter), 4)
  return nonce
}

function encrypt(channel: Channel, counter: number, plaintext: Buffer): Buffer {
  const cipher = createCipheriv('aes-256-gcm', channel.key!, nonceFor(counter))
  cipher.setAAD(Buffer.from(associatedData(channel)))
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

function decrypt(channel: Channel, counter: number, encoded: Buffer): Buffer {
  if (encoded.byteLength < 16) throw new Error('short frame')
  const decipher = createDecipheriv('aes-256-gcm', channel.key!, nonceFor(counter))
  decipher.setAAD(Buffer.from(associatedData(channel)))
  decipher.setAuthTag(encoded.subarray(encoded.byteLength - 16))
  return Buffer.concat([decipher.update(encoded.subarray(0, encoded.byteLength - 16)), decipher.final()])
}

function acceptCounter(channel: Channel, counter: number): boolean {
  if (counter <= channel.receiveMax - REPLAY_WINDOW) return false
  if (channel.received.has(counter)) return false
  channel.received.add(counter)
  if (counter > channel.receiveMax) {
    channel.receiveMax = counter
    for (const value of channel.received) if (value <= counter - REPLAY_WINDOW) channel.received.delete(value)
  }
  return true
}
function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

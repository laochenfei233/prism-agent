import { afterEach, describe, expect, it } from 'vitest'
import { createSocket } from 'node:dgram'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { generateIdentity, publicKeyOf, signMessage } from '../src/identity.ts'
import { canonicalJson } from '../src/canonical.ts'
import { PeerEndpoint, type PeerSocket } from '../src/transport.ts'
import { parsePresence, encodePresence } from '../src/discovery.ts'

describe('local discovery records', () => {
  it('round-trips an announcement and rejects malformed records', () => {
    const identity = generateIdentity('A')
    const encoded = encodePresence(identity, 4100)
    const parsed = parsePresence(encoded, '192.168.1.2', 1234)
    expect(parsed).toMatchObject({ id: identity.id, name: 'A', port: 4100, host: '192.168.1.2', seenAt: 1234 })
    expect(parsePresence(Buffer.from('{"v":1,"kind":"announce"}'), 'h')).toBeUndefined()
    expect(parsePresence(Buffer.from(JSON.stringify({ ...JSON.parse(encoded.toString()), port: 70000 })), 'h')).toBeUndefined()
    expect(parsePresence(Buffer.alloc(2000, 1), 'h')).toBeUndefined()
  })
})

describe('PeerEndpoint', () => {
  const endpoints: PeerEndpoint[] = []
  afterEach(() => {
    for (const endpoint of endpoints.splice(0)) endpoint.dispose()
  })

  function makePair() {
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const received: Buffer[] = []
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, () => undefined)
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, (_id, data) => received.push(Buffer.from(data)))
    endpoints.push(aEndpoint, bEndpoint)
    return { a, b, aEndpoint, bEndpoint, received }
  }

  it('connects, authenticates, and transfers fragmented messages in both directions', async () => {
    const { a, b, aEndpoint, bEndpoint, received } = makePair()
    await aEndpoint.listen()
    await bEndpoint.listen()
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }])
    const payload = Buffer.from(JSON.stringify({ text: 'x'.repeat(3500), id: a.id }))
    await aEndpoint.send(b.id, payload)
    await waitFor(() => received.length === 1)
    const first = received[0]
    if (first === undefined) throw new Error('payload missing')
    expect(first.equals(payload)).toBe(true)
    const reply = Buffer.from('pong')
    const atB: Buffer[] = []
    // B's handler only records incoming; send back through a fresh endpoint
    // callback is not observable here, so assert the reverse direction via A's
    // receipt by constructing it with an event queue.
    const atA: Buffer[] = []
    const a2 = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, (_id, data) => atA.push(Buffer.from(data)))
    endpoints.push(a2)
    await a2.listen()
    await bEndpoint.connect(publicKeyOf(a), [{ host: '127.0.0.1', port: a2.port }], 2_000)
    await bEndpoint.send(a.id, reply)
    await waitFor(() => atA.length === 1)
    const replyBytes = atA[0]
    if (replyBytes === undefined) throw new Error('reply missing')
    expect(Buffer.from(replyBytes).toString()).toBe('pong')
    expect(atB).toEqual([])
  })

  it('lets the responder send back on the same authenticated channel', async () => {
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const atA: Buffer[] = []
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, (_id, data) => atA.push(Buffer.from(data)))
    let bEndpoint: PeerEndpoint | undefined
    bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, (_id, data) => {
      void bEndpoint?.send(a.id, Buffer.concat([Buffer.from('echo:'), Buffer.from(data)]))
    })
    endpoints.push(aEndpoint, bEndpoint)
    await aEndpoint.listen()
    await bEndpoint.listen()
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }])
    await aEndpoint.send(b.id, Buffer.from('ping'))
    await waitFor(() => atA.length === 1)
    expect(Buffer.from(atA[0]!).toString()).toBe('echo:ping')
  })

  it('refuses an untrusted peer and a missing candidate', async () => {
    const { aEndpoint, b, bEndpoint } = makePair()
    const stranger = generateIdentity('stranger')
    await aEndpoint.listen()
    await bEndpoint.listen()
    await expect(aEndpoint.connect(publicKeyOf(stranger), [{ host: '127.0.0.1', port: bEndpoint.port }], 100)).rejects.toThrow(/not trusted/)
    await expect(aEndpoint.connect(publicKeyOf(b), [])).rejects.toThrow(/no candidates/)
  })

  it('resolves a simultaneous connect tie with one working session', async () => {
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const atA: Buffer[] = []
    const atB: Buffer[] = []
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, (_id, data) => atA.push(Buffer.from(data)), undefined, { heartbeatMs: 0 })
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, (_id, data) => atB.push(Buffer.from(data)), undefined, { heartbeatMs: 0 })
    endpoints.push(aEndpoint, bEndpoint)
    await aEndpoint.listen()
    await bEndpoint.listen()
    await Promise.all([
      aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }], 2_000),
      bEndpoint.connect(publicKeyOf(a), [{ host: '127.0.0.1', port: aEndpoint.port }], 2_000),
    ])
    expect(aEndpoint.isConnected(b.id)).toBe(true)
    expect(bEndpoint.isConnected(a.id)).toBe(true)
    await aEndpoint.send(b.id, Buffer.from('from-a'))
    await bEndpoint.send(a.id, Buffer.from('from-b'))
    await waitFor(() => atA.length === 1 && atB.length === 1)
    expect(atB[0]!.toString()).toBe('from-a')
    expect(atA[0]!.toString()).toBe('from-b')
  })

  it('keeps the receive window intact when an unauthenticated frame arrives', async () => {
    const frames: Buffer[] = []
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const received: Buffer[] = []
    const spySocket = (): PeerSocket => {
      const socket = createSocket({ type: 'udp4', reuseAddr: true })
      return {
        onMessage: listener => { socket.on('message', (message, remote) => listener(message, remote)) },
        onError: listener => { socket.on('error', listener) },
        bind: (port, host) => new Promise<number>((resolve, reject) => {
          socket.once('error', reject)
          socket.bind(port, host, () => {
            socket.off('error', reject)
            resolve(socket.address().port)
          })
        }),
        send: (data, port, host, callback) => {
          frames.push(Buffer.from(data))
          socket.send(data, port, host, callback)
        },
        close: () => { socket.close() },
      }
    }
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, () => undefined, undefined, { createSocket: spySocket, heartbeatMs: 0 })
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, (_id, data) => received.push(Buffer.from(data)), undefined, { heartbeatMs: 0 })
    endpoints.push(aEndpoint, bEndpoint)
    await aEndpoint.listen()
    await bEndpoint.listen()
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }], 2_000)
    const hello = frames
      .map(frame => { try { return JSON.parse(frame.toString('utf8')) as Record<string, unknown> } catch { return undefined } })
      .find(frame => frame?.t === 'h')
    const session = hello?.s
    if (typeof session !== 'string') throw new Error('hello session missing')
    const attacker = createSocket({ type: 'udp4' })
    await new Promise<void>(resolve => { attacker.bind(0, '127.0.0.1', () => { resolve() }) })
    const forged = Buffer.from(JSON.stringify({
      t: 'd', s: session, f: a.id, n: 1_000_000, x: randomBytes(64).toString('base64url'),
    }), 'utf8')
    await new Promise<void>((resolve, reject) => {
      attacker.send(forged, bEndpoint.port, '127.0.0.1', (error) => { if (error) reject(error); else resolve() })
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    await aEndpoint.send(b.id, Buffer.from('still-delivered'))
    await waitFor(() => received.length === 1)
    expect(Buffer.from(received[0]!).toString()).toBe('still-delivered')
    attacker.close()
  })

  it('detects a silent peer through heartbeats and fails pending sends as unknown', async () => {
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const down: string[] = []
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, () => undefined, undefined, {
      heartbeatMs: 30,
      onPeerDown: peerId => { down.push(peerId) },
    })
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, () => undefined, undefined, { heartbeatMs: 30 })
    endpoints.push(aEndpoint, bEndpoint)
    await aEndpoint.listen()
    const portB = await bEndpoint.listen()
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: portB }], 2_000)
    expect(aEndpoint.isConnected(b.id)).toBe(true)
    // Disposing B without notifying A leaves A's socket open but the peer silent.
    bEndpoint.dispose()
    const pending = aEndpoint.send(b.id, Buffer.from('x'.repeat(3000)))
    await expect(pending).rejects.toThrow(/outcome is unknown/)
    await waitFor(() => aEndpoint.isConnected(b.id) === false, 3_000)
    expect(down).toEqual([b.id])
  })

  it('ignores a stale hello from the larger-id peer after the smaller-id initiator is established', async () => {
    let a = generateIdentity('A')
    let b = generateIdentity('B')
    for (let attempt = 0; attempt < 64 && a.id > b.id; attempt += 1) {
      a = generateIdentity('A')
      b = generateIdentity('B')
    }
    if (a.id > b.id) throw new Error('could not order identities for the tie-break test')
    const received: Buffer[] = []
    let portA = 0
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, () => undefined, undefined, { heartbeatMs: 1_000 })
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, (_id, data) => received.push(Buffer.from(data)), undefined, { heartbeatMs: 1_000 })
    endpoints.push(aEndpoint, bEndpoint)
    portA = await aEndpoint.listen()
    await bEndpoint.listen()
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }], 2_000)
    expect(aEndpoint.isConnected(b.id)).toBe(true)
    const ephemeral = generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
    const session = randomBytes(18).toString('base64url')
    const hello = Buffer.from(JSON.stringify({
      t: 'h', s: session, f: b.id, o: a.id, e: ephemeral,
      g: signMessage(b, canonicalJson({ kind: 'prism-peer-hello-v1', session, from: b.id, to: a.id, ephemeral })),
    }), 'utf8')
    const sender = createSocket({ type: 'udp4' })
    await new Promise<void>(resolve => { sender.bind(0, '127.0.0.1', () => { resolve() }) })
    await new Promise<void>((resolve, reject) => {
      sender.send(hello, portA, '127.0.0.1', (error) => { if (error) reject(error); else resolve() })
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    await aEndpoint.send(b.id, Buffer.from('still-working'))
    await waitFor(() => received.length === 1)
    expect(Buffer.from(received[0]!).toString()).toBe('still-working')
    sender.close()
  })
})

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

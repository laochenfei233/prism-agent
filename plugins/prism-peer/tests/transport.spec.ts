import { afterEach, describe, expect, it } from 'vitest'
import { generateIdentity, publicKeyOf } from '../src/identity.ts'
import { PeerEndpoint } from '../src/transport.ts'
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
})

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

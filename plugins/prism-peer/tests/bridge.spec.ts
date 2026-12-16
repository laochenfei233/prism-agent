import { afterEach, describe, expect, it } from 'vitest'
import { generateIdentity, publicKeyOf } from '../src/identity.ts'
import { PeerBridge, isAllowed, type ConnectionBridgeLike, type GatewayBridgeLike } from '../src/bridge.ts'
import { PeerEndpoint } from '../src/transport.ts'
import type { PeerPermission } from '../src/types.ts'

function fakeConnection(calls?: string[]): ConnectionBridgeLike {
  return {
    createPeer() {
      return { dispose: async () => undefined }
    },
    createSharedFetchHandler() {
      return {
        async fetch(request: Request): Promise<Response> {
          const path = new URL(request.url).pathname
          if (path === '/api/session/list') return Response.json({ items: [{ sessionId: 's1' }] })
          calls?.push(path)
          if (path === '/api/session/prompt') return Response.json({ ok: true })
          if (path === '/api/$events/result') return Response.json({ ok: true })
          return new Response('not found', { status: 404 })
        },
      }
    },
  }
}

function fakeGateway(): GatewayBridgeLike {
  return {
    wireStream: {
      async open(endpoint: string): Promise<AsyncIterable<unknown>> {
        if (endpoint !== '$events') return (async function* () {})()
        return (async function* () {
          yield { type: 'ready', clientId: 'c1', host: { home: '/home/a' } }
          yield { type: 'waterfall', event: 'approval/request', eventId: 'e1' }
          yield { type: 'emit', event: 'api-session/added', args: [] }
        })()
      },
    },
  }
}

describe('PeerBridge', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const fn of cleanups.splice(0)) fn() })

  async function pair(permission: { value: PeerPermission }) {
    const calls: string[] = []
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    let bridgeA: PeerBridge | undefined
    let bridgeB: PeerBridge | undefined
    const aEndpoint = new PeerEndpoint(a, () => publicKeyOf(b), (id, data) => bridgeA?.handleMessage(id, data))
    const bEndpoint = new PeerEndpoint(b, () => publicKeyOf(a), (id, data) => bridgeB?.handleMessage(id, data))
    await aEndpoint.listen()
    await bEndpoint.listen()
    bridgeA = new PeerBridge(aEndpoint, fakeConnection(), fakeGateway(), () => 'control')
    bridgeB = new PeerBridge(bEndpoint, fakeConnection(calls), fakeGateway(), id => id === a.id ? permission.value : undefined)
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }])
    cleanups.push(() => { bridgeA?.dispose(); bridgeB?.dispose(); aEndpoint.dispose(); bEndpoint.dispose() })
    return { a, b, bridgeA, bridgeB, calls }
  }

  it('checks the remote host permission for unary calls', async () => {
    const permission: { value: PeerPermission } = { value: 'observe' }
    const { b, bridgeA } = await pair(permission)
    const list = await bridgeA.call(b.id, '/api/session/list', 'POST', { 'content-type': 'application/json' }, '{}')
    expect(list.status).toBe(200)
    expect(JSON.parse(Buffer.from(list.body).toString())).toEqual({ items: [{ sessionId: 's1' }] })
    const denied = await bridgeA.call(b.id, '/api/session/prompt', 'POST', { 'content-type': 'application/json' }, '{}')
    expect(denied.status).toBe(403)
    permission.value = 'control'
    const allowed = await bridgeA.call(b.id, '/api/session/prompt', 'POST', { 'content-type': 'application/json' }, '{}')
    expect(allowed.status).toBe(200)
    expect(isAllowed('observe', 'session/prompt')).toBe(false)
    expect(isAllowed('control', 'session/prompt')).toBe(true)
  })

  it('rejects unreachable, unpaired, and disallowed requests at the remote host', async () => {
    const permission: { value: PeerPermission } = { value: 'observe' }
    const { b, bridgeA } = await pair(permission)
    const result = await bridgeA.call(b.id, '/api/peer/forward', 'POST', {}, '{}')
    expect(result.status).toBe(403)
    expect(isAllowed('observe', '$events/result')).toBe(false)
    expect(isAllowed('observe', 'userQuestions/answer')).toBe(false)
    expect(isAllowed('observe', 'fileUploads/upload')).toBe(false)
    expect(isAllowed('control', 'userQuestions/answer')).toBe(true)
  })

  it('streams events and hides waterfall prompts from observation-only peers', async () => {
    const permission: { value: PeerPermission } = { value: 'observe' }
    const { b, bridgeA, calls } = await pair(permission)
    const streamId = await bridgeA.open(b.id, '$events', {}, 'observe-events')
    const first = await bridgeA.next(b.id, streamId)
    expect(first).toMatchObject({ value: { type: 'ready' } })
    const second = await bridgeA.next(b.id, streamId)
    expect(second).toMatchObject({ value: { type: 'emit' } })
    const end = await bridgeA.next(b.id, streamId)
    expect(end.done).toBe(true)
    expect(calls).toContain('/api/$events/result')

    permission.value = 'control'
    const controlId = await bridgeA.open(b.id, '$events', {}, 'control-events')
    expect((await bridgeA.next(b.id, controlId)).value).toMatchObject({ type: 'ready' })
    expect((await bridgeA.next(b.id, controlId)).value).toMatchObject({ type: 'waterfall' })
    bridgeA.cancel(b.id, controlId)
  })

  it('fails pending calls and aborts inbound streams with an unknown outcome on peer loss', async () => {
    const permission: { value: PeerPermission } = { value: 'observe' }
    const { b, bridgeA } = await pair(permission)
    const pending = bridgeA.call(b.id, '/api/session/list', 'POST', {}, '{}')
    bridgeA.handlePeerDown(b.id)
    await expect(pending).rejects.toThrow(/outcome is unknown/)

    const aborted: string[] = []
    const gateway: GatewayBridgeLike = {
      wireStream: {
        async open(endpoint, _payload, _uplink, _peer, signal) {
          return (async function* () {
            signal.addEventListener('abort', () => { aborted.push(endpoint) })
            yield { type: 'ready', clientId: 'c1', host: { home: '/home/a' } }
            await new Promise(() => undefined)
          })()
        },
      },
    }
    const a2 = generateIdentity('A2')
    let bridgeA2: PeerBridge | undefined
    let bridgeB2: PeerBridge | undefined
    const aEndpoint = new PeerEndpoint(a2, () => publicKeyOf(b), (id, data) => { bridgeA2?.handleMessage(id, data) })
    const bEndpoint = new PeerEndpoint(b, () => publicKeyOf(a2), (id, data) => { bridgeB2?.handleMessage(id, data) })
    await aEndpoint.listen()
    await bEndpoint.listen()
    bridgeA2 = new PeerBridge(aEndpoint, fakeConnection(), gateway, () => 'control')
    bridgeB2 = new PeerBridge(bEndpoint, fakeConnection(), gateway, () => 'observe')
    cleanups.push(() => { bridgeA2?.dispose(); bridgeB2?.dispose(); aEndpoint.dispose(); bEndpoint.dispose() })
    await aEndpoint.connect(publicKeyOf(b), [{ host: '127.0.0.1', port: bEndpoint.port }])
    const streamId = await bridgeA2.open(b.id, '$events', {}, 'observe-loss')
    const ready = await bridgeA2.next(b.id, streamId)
    expect(ready.value).toMatchObject({ type: 'ready' })
    bridgeB2.handlePeerDown(a2.id)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(aborted).toEqual(['$events'])
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSocket } from 'node:dgram'
import { apply } from '../src/index.ts'

interface Route {
  path: string
  fetch(request: Request): Promise<Response>
}

interface SessionItem {
  sessionId: string
  updatedAt: number
  running: boolean
  blank?: boolean
  origin?: 'subagent'
  agentAvailable?: boolean
  cwd?: string
  projections?: { kind: 'sequenced'; asOfSeq: number; values: { title?: string } }
}

interface HostOptions {
  listError?: string
  gateway?: {
    wireStream: {
      open(
        endpoint: string,
        payload: unknown,
        uplink: AsyncIterable<unknown>,
        peer: unknown,
        signal: AbortSignal,
      ): Promise<AsyncIterable<unknown>>
    }
  }
}

function hostContext(home: string, routes: Route[], items: SessionItem[], options: HostOptions = {}) {
  const disposers: Array<() => void> = []
  const connection = {
    fetch: {
      register(route: Route) {
        routes.push(route)
        return () => {
          const index = routes.indexOf(route)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    },
    createSharedFetchHandler() {
      return {
        async fetch(request: Request): Promise<Response> {
          const path = new URL(request.url).pathname
          const body = await request.json() as {
            rpcId?: unknown
            payload?: { args?: { request?: { sessionId?: unknown } } }
          }
          const rpcId = typeof body.rpcId === 'string' ? body.rpcId : 'missing'
          if (path === '/api/session/list') {
            if (options.listError !== undefined) return Response.json({ error: options.listError }, { status: 403 })
            return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: { items } } })
          }
          if (path === '/api/session/state') {
            const sessionId = body.payload?.args?.request?.sessionId
            const pendingInput = sessionId === 's-run' ? ['approval'] : []
            return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: { pendingInput } } })
          }
          if (path === '/api/session/prompt') {
            return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: { ok: true } } })
          }
          return new Response('not found', { status: 404 })
        },
      }
    },
    createPeer() {
      return { dispose: async () => undefined }
    },
  }
  const ctx = {
    get(name: string) {
      if (name === 'connection') return connection
      if (name === 'dshHomePath') return () => home
      if (name === 'typertGateway') return options.gateway
      return undefined
    },
    effect(fn: () => (() => void) | void) {
      const dispose = fn()
      if (dispose !== undefined) disposers.push(dispose)
    },
  }
  return { ctx, dispose: () => { for (const fn of disposers.splice(0)) fn() } }
}

async function callJson(routes: Route[], path: string, body?: unknown): Promise<Record<string, unknown>> {
  const route = routes.find(item => item.path === path)
  if (route === undefined) throw new Error(`missing route ${path}`)
  const response = await route.fetch(new Request(`http://localhost${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  }))
  return await response.json() as Record<string, unknown>
}

async function waitEnabled(routes: Route[]): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const status = await callJson(routes, '/api/peer/status')
    if (status.enabled === true) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('peer endpoint did not start')
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const start = Date.now()
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

async function identityAndPort(routes: Route[]): Promise<{ id: string; port: number }> {
  const status = await callJson(routes, '/api/peer/status')
  const identity = status.identity
  if (identity === null || typeof identity !== 'object' || Array.isArray(identity)) throw new Error('identity missing')
  const id = (identity as Record<string, unknown>).id
  const port = status.port
  if (typeof id !== 'string' || typeof port !== 'number') throw new Error('identity or port missing')
  return { id, port }
}

async function pair(routesA: Route[], routesB: Route[]): Promise<void> {
  const invite = await callJson(routesA, '/api/peer/invite', { candidates: [] })
  const accepted = await callJson(routesB, '/api/peer/accept', { inviteToken: invite.token })
  await callJson(routesB, '/api/peer/confirm', { pairingId: accepted.pairingId, code: accepted.code })
  await callJson(routesA, '/api/peer/complete', { inviteToken: invite.token, acceptToken: accepted.token, code: accepted.code })
}

async function freeUdpPort(): Promise<number> {
  const socket = createSocket({ type: 'udp4' })
  const port = await new Promise<number>((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => { resolve(socket.address().port) })
  })
  socket.close()
  return port
}

describe('peer resilience', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const fn of cleanups.splice(0)) fn() })

  it('summarizes remote sessions with ordering and counts', async () => {
    const items: SessionItem[] = [
      { sessionId: 's-old', updatedAt: 100, running: false, cwd: '/work/alpha', projections: { kind: 'sequenced', asOfSeq: 1, values: { title: 'Alpha task' } } },
      { sessionId: 's-run', updatedAt: 300, running: true, agentAvailable: true, cwd: '/work/beta' },
      { sessionId: 's-mid', updatedAt: 200, running: false },
      { sessionId: 's-blank', updatedAt: 400, running: false, blank: true },
      { sessionId: 's-child', updatedAt: 500, running: false, origin: 'subagent' },
    ]
    const routesA: Route[] = []
    const routesB: Route[] = []
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-summary-a-')), routesA, [])
    const b = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-summary-b-')), routesB, items)
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    await waitEnabled(routesA)
    await waitEnabled(routesB)
    const { id: idB, port: portB } = await identityAndPort(routesB)
    await pair(routesA, routesB)
    const status = await callJson(routesA, '/api/peer/status')
    const devices = status.devices as Array<{ id?: string; name?: string }>
    expect(devices[0]).toMatchObject({ id: idB, name: 'B' })
    const disconnected = await callJson(routesA, '/api/peer/summary', { id: idB })
    expect(disconnected.error).toBe('peer is not connected')
    await callJson(routesA, '/api/peer/connect', { id: idB, candidates: [{ host: '127.0.0.1', port: portB }] })
    const summary = await callJson(routesA, '/api/peer/summary', { id: idB })
    expect(summary.total).toBe(3)
    expect(summary.running).toBe(1)
    expect(summary.pending).toBe(1)
    const sessions = summary.sessions as Array<{ sessionId: string; title?: string; running: boolean }>
    expect(sessions.map(session => session.sessionId)).toEqual(['s-run', 's-mid', 's-old'])
    expect(sessions[2]?.title).toBe('Alpha task')
    const unpaired = await callJson(routesA, '/api/peer/summary', { id: 'not-paired' })
    expect(unpaired.error).toBe('device is not paired')
  })

  it('reports the remote refusal text from a session summary', async () => {
    const routesA: Route[] = []
    const routesB: Route[] = []
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-refuse-a-')), routesA, [])
    const b = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-refuse-b-')), routesB, [], { listError: 'permission denied by policy' })
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    await waitEnabled(routesA)
    await waitEnabled(routesB)
    const { id: idB, port: portB } = await identityAndPort(routesB)
    await pair(routesA, routesB)
    await callJson(routesA, '/api/peer/connect', { id: idB, candidates: [{ host: '127.0.0.1', port: portB }] })
    const summary = await callJson(routesA, '/api/peer/summary', { id: idB })
    expect(summary.error).toContain('permission denied by policy')
  })

  it('keeps a working session when both sides connect at the same time', async () => {
    const routesA: Route[] = []
    const routesB: Route[] = []
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-glare-a-')), routesA, [])
    const b = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-glare-b-')), routesB, [])
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    await waitEnabled(routesA)
    await waitEnabled(routesB)
    const { id: idA, port: portA } = await identityAndPort(routesA)
    const { id: idB, port: portB } = await identityAndPort(routesB)
    await pair(routesA, routesB)
    const [resultA, resultB] = await Promise.all([
      callJson(routesA, '/api/peer/connect', { id: idB, candidates: [{ host: '127.0.0.1', port: portB }] }),
      callJson(routesB, '/api/peer/connect', { id: idA, candidates: [{ host: '127.0.0.1', port: portA }] }),
    ])
    expect(resultA.connected).toBe(true)
    expect(resultB.connected).toBe(true)
    const fromA = await callJson(routesA, '/api/peer/forward', {
      deviceId: idB, path: '/api/session/list', method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r-a', method: 'session/list', payload: {} }),
    })
    expect(fromA).toMatchObject({ result: { ok: true } })
    const fromB = await callJson(routesB, '/api/peer/forward', {
      deviceId: idA, path: '/api/session/list', method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r-b', method: 'session/list', payload: {} }),
    })
    expect(fromB).toMatchObject({ result: { ok: true } })
  })

  it('detects a dropped peer and reconnects after it restarts with the same identity', async () => {
    const portB = await freeUdpPort()
    const routesA: Route[] = []
    const routesB: Route[] = []
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-reconnect-a-')), routesA, [])
    const homeB = await mkdtemp(join(tmpdir(), 'prism-peer-reconnect-b-'))
    const b = hostContext(homeB, routesB, [])
    cleanups.push(a.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false, heartbeatMs: 100 })
    apply(b.ctx, { enabled: true, name: 'B', port: portB, discovery: false, heartbeatMs: 100 })
    await waitEnabled(routesA)
    await waitEnabled(routesB)
    const { id: idB } = await identityAndPort(routesB)
    await pair(routesA, routesB)
    const connected = await callJson(routesA, '/api/peer/connect', { id: idB, candidates: [{ host: '127.0.0.1', port: portB }] })
    expect(connected.connected).toBe(true)
    b.dispose()
    await waitFor(async () => {
      const status = await callJson(routesA, '/api/peer/status')
      const devices = status.devices as Array<{ connected: boolean }>
      return devices[0]?.connected === false
    }, 4_000)

    const routesB2: Route[] = []
    const b2 = hostContext(homeB, routesB2, [])
    cleanups.push(b2.dispose)
    apply(b2.ctx, { enabled: true, name: 'B', port: portB, discovery: false, heartbeatMs: 100 })
    await waitEnabled(routesB2)
    await waitFor(async () => {
      const status = await callJson(routesA, '/api/peer/status')
      const devices = status.devices as Array<{ connected: boolean }>
      return devices[0]?.connected === true
    }, 8_000)
    const forwarded = await callJson(routesA, '/api/peer/forward', {
      deviceId: idB, path: '/api/session/list', method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r-after', method: 'session/list', payload: {} }),
    })
    expect(forwarded).toMatchObject({ result: { ok: true } })
  })

  it('aborts bridge streams on session replacement and revocation', async () => {
    const aborted: string[] = []
    const gateway: HostOptions['gateway'] = {
      wireStream: {
        async open(endpoint, _payload, _uplink, _peer, signal) {
          return (async function* () {
            signal.addEventListener('abort', () => { aborted.push(endpoint) })
            yield { type: 'ready', clientId: 'c1', host: { home: '/' } }
            await new Promise(() => undefined)
          })()
        },
      },
    }
    const routesA: Route[] = []
    const routesB: Route[] = []
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-streams-a-')), routesA, [])
    const b = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-streams-b-')), routesB, [], { gateway })
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    await waitEnabled(routesA)
    await waitEnabled(routesB)
    const { id: idA } = await identityAndPort(routesA)
    const { id: idB, port: portB } = await identityAndPort(routesB)
    await pair(routesA, routesB)
    const candidates = [{ host: '127.0.0.1', port: portB }]
    await callJson(routesA, '/api/peer/connect', { id: idB, candidates })
    await callJson(routesA, '/api/peer/stream', { deviceId: idB, op: 'open', streamId: 's1', endpoint: '$events', payload: {} })
    const ready1 = await callJson(routesA, '/api/peer/stream', { deviceId: idB, op: 'next', streamId: 's1' })
    expect(ready1.value).toMatchObject({ type: 'ready' })
    await callJson(routesA, '/api/peer/connect', { id: idB, candidates })
    await waitFor(async () => aborted.length >= 1, 3_000)
    expect(aborted).toEqual(['$events'])

    await callJson(routesA, '/api/peer/stream', { deviceId: idB, op: 'open', streamId: 's2', endpoint: '$events', payload: {} })
    const ready2 = await callJson(routesA, '/api/peer/stream', { deviceId: idB, op: 'next', streamId: 's2' })
    expect(ready2.value).toMatchObject({ type: 'ready' })
    await callJson(routesB, '/api/peer/revoke', { id: idA })
    await waitFor(async () => aborted.length >= 2, 3_000)
    expect(aborted).toEqual(['$events', '$events'])
  })
})

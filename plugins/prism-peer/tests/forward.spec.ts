import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'

interface Route {
  path: string
  fetch(request: Request): Promise<Response>
}

function host(routes: Route[], home: string, calls: string[]) {
  const disposers: Array<() => void> = []
  const connection = {
    fetch: {
      register(route: Route) {
        routes.push(route)
        return () => { routes.splice(routes.indexOf(route), 1) }
      },
    },
    createSharedFetchHandler() {
      return {
        async fetch(request: Request, peer: { dispose?: () => Promise<void> | void }): Promise<Response> {
          const path = new URL(request.url).pathname
          calls.push(`${path}:${peer.dispose === undefined ? 'no-peer' : 'peer'}`)
          if (path === '/api/session/list') return Response.json({ items: [{ sessionId: 's1' }] })
          if (path === '/api/session/prompt') return Response.json({ ok: true })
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

describe('forward route integration', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const fn of cleanups.splice(0)) fn() })

  it('forwards session calls and enforces the remote host permission', async () => {
    const routesA: Route[] = []
    const routesB: Route[] = []
    const callsA: string[] = []
    const callsB: string[] = []
    const a = host(routesA, await mkdtemp(join(tmpdir(), 'prism-peer-forward-a-')), callsA)
    const b = host(routesB, await mkdtemp(join(tmpdir(), 'prism-peer-forward-b-')), callsB)
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    await waitEnabled(routesA)
    await waitEnabled(routesB)
    const statusB = await callJson(routesB, '/api/peer/status')
    const identityB = statusB.identity
    if (identityB === null || typeof identityB !== 'object' || Array.isArray(identityB)) throw new Error('identity missing')
    const idB = (identityB as Record<string, unknown>).id
    const portB = statusB.port
    if (typeof idB !== 'string' || typeof portB !== 'number') throw new Error('peer identity missing')
    const statusA = await callJson(routesA, '/api/peer/status')
    const identityA = statusA.identity
    if (identityA === null || typeof identityA !== 'object' || Array.isArray(identityA)) throw new Error('identity missing')
    const idA = (identityA as Record<string, unknown>).id
    if (typeof idA !== 'string') throw new Error('peer id missing')
    const invite = await callJson(routesA, '/api/peer/invite', { candidates: [{ host: '127.0.0.1', port: 4000 }] })
    const accepted = await callJson(routesB, '/api/peer/accept', { inviteToken: invite.token })
    await callJson(routesB, '/api/peer/confirm', { pairingId: accepted.pairingId, code: accepted.code })
    await callJson(routesA, '/api/peer/complete', { inviteToken: invite.token, acceptToken: accepted.token, code: accepted.code })
    await callJson(routesA, '/api/peer/connect', { id: idB, candidates: [{ host: '127.0.0.1', port: portB }] })

    const list = await callJson(routesA, '/api/peer/forward', {
      deviceId: idB, path: '/api/session/list', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    expect(list).toEqual({ items: [{ sessionId: 's1' }] })
    expect(callsB).toContain('/api/session/list:peer')
    expect(callsA).toEqual([])

    const denied = await callJson(routesA, '/api/peer/forward', {
      deviceId: idB, path: '/api/session/prompt', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    expect(denied).toMatchObject({ error: 'this action is not permitted' })

    const permission = await callJson(routesB, '/api/peer/permission', { id: idA, permission: 'control' })
    expect(permission.permission).toBe('control')
    const allowed = await callJson(routesA, '/api/peer/forward', {
      deviceId: idB, path: '/api/session/prompt', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    expect(allowed).toEqual({ ok: true })
  })
})

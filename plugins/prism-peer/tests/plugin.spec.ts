import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'

interface Route {
  path: string
  fetch(request: Request): Promise<Response>
}

function hostContext(home: string, routes: Route[], webServer?: { tapIndex(transform: (html: string) => string): () => void }) {
  const disposers: Array<() => void> = []
  const ctx = {
    get(name: string) {
      if (name === 'connection') {
        return {
          fetch: {
            register(route: Route) {
              routes.push(route)
              return () => { routes.splice(routes.indexOf(route), 1) }
            },
          },
        }
      }
      if (name === 'dshHomePath') return () => home
      if (name === 'webServer') return webServer
      return undefined
    },
    effect(fn: () => (() => void) | void) {
      const dispose = fn()
      if (dispose !== undefined) disposers.push(dispose)
    },
  }
  return { ctx, dispose: () => { for (const fn of disposers.splice(0)) fn() } }
}

async function call(routes: Route[], path: string, method = 'GET', body?: unknown): Promise<Record<string, unknown>> {
  const route = routes.find(item => item.path === path)
  if (route === undefined) throw new Error(`missing route ${path}`)
  const response = await route.fetch(new Request(`http://localhost${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  }))
  return await response.json() as Record<string, unknown>
}

describe('plugin routes', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const fn of cleanups.splice(0)) fn() })

  it('completes pairing, sets permissions, and revokes', async () => {
    const routesA: Route[] = []
    const routesB: Route[] = []
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-a-')), routesA)
    const b = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-b-')), routesB)
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [statusA, statusB] = await Promise.all([call(routesA, '/api/peer/status'), call(routesB, '/api/peer/status')])
      if (statusA.enabled === true && statusB.enabled === true) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const statusA = await call(routesA, '/api/peer/status')
    expect(statusA.enabled).toBe(true)
    const invite = await call(routesA, '/api/peer/invite', 'POST', { candidates: [{ host: '127.0.0.1', port: 4000 }] })
    expect(typeof invite.token).toBe('string')
    const accepted = await call(routesB, '/api/peer/accept', 'POST', { inviteToken: invite.token })
    expect(typeof accepted.token).toBe('string')
    expect(typeof accepted.code).toBe('string')
    const confirmed = await call(routesB, '/api/peer/confirm', 'POST', { pairingId: accepted.pairingId, code: accepted.code })
    expect(confirmed.permission).toBe('observe')
    const wrong = await call(routesB, '/api/peer/complete', 'POST', {
      inviteToken: invite.token, acceptToken: accepted.token, code: '000000',
    })
    expect(wrong.error).toBeDefined()
    const completed = await call(routesA, '/api/peer/complete', 'POST', {
      inviteToken: invite.token, acceptToken: accepted.token, code: accepted.code,
    })
    expect(completed.permission).toBe('observe')
    const after = await call(routesA, '/api/peer/status')
    expect(Array.isArray(after.devices) ? after.devices.length : -1).toBe(1)
    const peer = completed.peer
    if (peer === null || typeof peer !== 'object' || Array.isArray(peer)) throw new Error('peer missing')
    const peerId = (peer as Record<string, unknown>).id
    if (typeof peerId !== 'string') throw new Error('peer id missing')
    const permission = await call(routesA, '/api/peer/permission', 'POST', { id: peerId, permission: 'control' })
    expect(permission.permission).toBe('control')
    await call(routesA, '/api/peer/revoke', 'POST', { id: peerId })
    const revoked = await call(routesA, '/api/peer/status')
    expect(Array.isArray(revoked.devices) ? revoked.devices.length : -1).toBe(0)
  })

  it('leaves the endpoint disabled without explicit configuration', async () => {
    const routes: Route[] = []
    const host = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-off-')), routes)
    cleanups.push(host.dispose)
    apply(host.ctx, {})
    const status = await call(routes, '/api/peer/status')
    expect(status.enabled).toBe(false)
    expect(status.error).toBeUndefined()
    const invite = await call(routes, '/api/peer/invite', 'POST', {})
    expect(invite.error).toBeDefined()
  })
  it('connects a trusted peer with supplied candidates and injects the viewer carrier', async () => {
    const routesA: Route[] = []
    const routesB: Route[] = []
    const transforms: Array<(html: string) => string> = []
    const webServer = { tapIndex(transform: (html: string) => string) { transforms.push(transform); return () => undefined } }
    const a = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-connect-a-')), routesA, webServer)
    const b = hostContext(await mkdtemp(join(tmpdir(), 'prism-peer-connect-b-')), routesB)
    cleanups.push(a.dispose, b.dispose)
    apply(a.ctx, { enabled: true, name: 'A', port: 0, discovery: false })
    apply(b.ctx, { enabled: true, name: 'B', port: 0, discovery: false })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [statusA, statusB] = await Promise.all([call(routesA, '/api/peer/status'), call(routesB, '/api/peer/status')])
      if (statusA.enabled === true && statusB.enabled === true) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const statusB = await call(routesB, '/api/peer/status')
    const identityB = statusB.identity
    if (identityB === null || typeof identityB !== 'object' || Array.isArray(identityB)) throw new Error('identity missing')
    const idB = (identityB as Record<string, unknown>).id
    const portB = statusB.port
    if (typeof idB !== 'string' || typeof portB !== 'number') throw new Error('peer identity/port missing')
    const invite = await call(routesA, '/api/peer/invite', 'POST', { candidates: [{ host: '127.0.0.1', port: 4000 }] })
    const accepted = await call(routesB, '/api/peer/accept', 'POST', { inviteToken: invite.token })
    await call(routesB, '/api/peer/confirm', 'POST', { pairingId: accepted.pairingId, code: accepted.code })
    await call(routesA, '/api/peer/complete', 'POST', { inviteToken: invite.token, acceptToken: accepted.token, code: accepted.code })
    const unknown = await call(routesA, '/api/peer/connect', 'POST', { id: 'not-paired', candidates: [{ host: '127.0.0.1', port: portB }] })
    expect(unknown.error).toBe('device is not paired')
    const noAddress = await call(routesA, '/api/peer/connect', 'POST', { id: idB })
    expect(noAddress.error).toBe('no candidate address is available')
    const connected = await call(routesA, '/api/peer/connect', 'POST', { id: idB, candidates: [{ host: '127.0.0.1', port: portB }] })
    expect(connected.connected).toBe(true)
    const after = await call(routesA, '/api/peer/status')
    const devices = after.devices
    expect(Array.isArray(devices) && devices.some(device => device !== null && typeof device === 'object' && (device as Record<string, unknown>).connected === true)).toBe(true)
    expect(transforms).toHaveLength(1)
    const transform = transforms[0]
    if (transform === undefined) throw new Error('viewer transform missing')
    const html = transform('<html><head></head><body></body></html>')
    expect(html).toContain('__DSH_TRANSPORT__')
    expect(html).toContain('prism-peer')
  })

})

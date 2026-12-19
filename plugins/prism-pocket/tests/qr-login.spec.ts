/**
 * The QR-login ticket: one single-use login URL per request, for the address
 * the status shows, refused while no address can be reached.
 *
 * Spec: docs/compose/specs/pocket-dual-login.md S2.3
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply, inject } from '../src/index.ts'
import { generateVapidKeys } from '../src/push/keys.ts'

// The checkout's `@deepseek-ai/dsh-llm` facade resolves to built declarations —
// not executable — so the route test stubs the one runtime export the plugin
// uses; the message object itself is never read here.
vi.mock('@deepseek-ai/dsh-llm', () => ({
  createUserMessage: (message: { content: unknown; source: unknown }) => message,
}))

/** The interface table the mocked `node:os` reports; empty means no LAN address. */
const osState: { interfaces: Record<string, readonly { address: string; family: string; internal: boolean }[] | undefined> } = { interfaces: {} }

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  networkInterfaces: () => osState.interfaces,
}))

afterEach(() => {
  osState.interfaces = {}
})

const LAN_ADDRESS = '192.0.2.23'
const PORT = 38081

/** Mount the plugin over fake carriers; the token provider counts its one-time mints. */
async function mount(hosts: string[], options: { provider?: 'lan' | 'tunnel'; tunnelUrl?: string; tokenLogin?: boolean } = {}): Promise<{
  callApi: (path: string, init?: RequestInit) => Promise<{ status: number; body: unknown }>
  mints: () => number
  close: () => Promise<void>
}> {
  const home = await mkdtemp(join(tmpdir(), 'pocket-qr-'))
  await mkdir(join(home, 'pocket'), { recursive: true })
  await writeFile(join(home, 'pocket', 'remote.json'), JSON.stringify({
    version: 1,
    provider: options.provider ?? 'lan',
    ...(options.tunnelUrl !== undefined ? { tunnelUrl: options.tunnelUrl } : {}),
  }))
  // Seeding the VAPID pair keeps activation read-only, so teardown cannot race a key write.
  await writeFile(join(home, 'pocket', 'keys.json'), JSON.stringify(await generateVapidKeys()))
  const apiRoutes = new Map<string, (request: Request) => Promise<Response>>()
  let mints = 0
  const ctx = new Context()
  ctx.provide('dshHomePath', () => home)
  ctx.provide('agents', {})
  ctx.provide('sessions', {})
  ctx.provide('sessionController', {})
  ctx.provide('attachments', {})
  ctx.provide('connection', {
    fetch: {
      register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => {
        apiRoutes.set(route.path, route.fetch)
        return () => { apiRoutes.delete(route.path) }
      },
    },
    isTrustedRequest: () => true,
  })
  if (options.tokenLogin !== false) {
    ctx.provide('connection.tokenLogin', {
      authenticatedUrl: (base: string) => `${base}?token=launch`,
      mintOneTimeLoginUrl: (base: string) => `${base}?token=once-${++mints}`,
    })
  }
  ctx.provide('webServer', {
    protocol: 'http:',
    host: hosts[0],
    hosts,
    register: () => () => {},
    registerUpgrade: () => () => {},
  })
  ctx.provide('webStartup', { host: hosts[0], port: PORT, trustedHosts: [] })
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return {
    callApi: async (path, init) => {
      const handler = apiRoutes.get(path)
      if (handler === undefined) throw new Error(`no api route ${path}`)
      const response = await handler(new Request(`http://127.0.0.1:${PORT}${path}`, init))
      return { status: response.status, body: await response.json() }
    },
    mints: () => mints,
    close: async () => {
      await fiber.dispose()
      // The VAPID key write starts lazily; retry while it lands.
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}

describe('pocket QR-login ticket', () => {
  it('mints a distinct single-use login URL for the address the status shows', async () => {
    osState.interfaces = { eth0: [{ address: LAN_ADDRESS, family: 'IPv4', internal: false }] }
    const pocket = await mount(['127.0.0.1', LAN_ADDRESS])
    try {
      const status = await pocket.callApi('/api/pocket/remote')
      const shown = (status.body as { phone: { accessUrl: string } }).phone.accessUrl
      const first = await pocket.callApi('/api/pocket/qr', { method: 'POST' })
      expect(first).toEqual({ status: 200, body: { url: `http://${LAN_ADDRESS}:${PORT}/?token=once-1`, expiresInMs: 120_000 } })
      // The ticket targets the same address as the pairing page the page shows.
      expect((first.body as { url: string }).url.startsWith(new URL(shown).origin)).toBe(true)

      const second = await pocket.callApi('/api/pocket/qr', { method: 'POST' })
      expect((second.body as { url: string }).url).toBe(`http://${LAN_ADDRESS}:${PORT}/?token=once-2`)
      expect(pocket.mints()).toBe(2)
    } finally {
      await pocket.close()
    }
  })

  it('refuses the ticket while the listener is not bound to the LAN address', async () => {
    osState.interfaces = { eth0: [{ address: LAN_ADDRESS, family: 'IPv4', internal: false }] }
    const pocket = await mount(['127.0.0.1'])
    try {
      const refused = await pocket.callApi('/api/pocket/qr', { method: 'POST' })
      expect(refused.status).toBe(409)
      expect(typeof (refused.body as { error: unknown }).error).toBe('string')
      expect(pocket.mints()).toBe(0)
    } finally {
      await pocket.close()
    }
  })

  it('refuses the ticket when the target carries a blocker', async () => {
    // A stored tunnel hostname no probe answers: the target exists, the blocker is not-serving.
    const pocket = await mount(['127.0.0.1', LAN_ADDRESS], { provider: 'tunnel', tunnelUrl: 'https://prism.invalid/' })
    try {
      const refused = await pocket.callApi('/api/pocket/qr', { method: 'POST' })
      expect(refused.status).toBe(409)
      expect(pocket.mints()).toBe(0)
    } finally {
      await pocket.close()
    }
  })

  it('refuses the ticket when no login-URL provider is mounted', async () => {
    osState.interfaces = { eth0: [{ address: LAN_ADDRESS, family: 'IPv4', internal: false }] }
    const pocket = await mount(['127.0.0.1', LAN_ADDRESS], { tokenLogin: false })
    try {
      const refused = await pocket.callApi('/api/pocket/qr', { method: 'POST' })
      expect(refused.status).toBe(409)
      expect(pocket.mints()).toBe(0)
    } finally {
      await pocket.close()
    }
  })

  it('mints nothing on the status reads the page polls', async () => {
    osState.interfaces = { eth0: [{ address: LAN_ADDRESS, family: 'IPv4', internal: false }] }
    const pocket = await mount(['127.0.0.1', LAN_ADDRESS])
    try {
      await pocket.callApi('/api/pocket/remote')
      await pocket.callApi('/api/pocket/remote')
      expect(pocket.mints()).toBe(0)
    } finally {
      await pocket.close()
    }
  })
})

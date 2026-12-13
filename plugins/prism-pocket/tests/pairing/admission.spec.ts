/** Route admission over the real WebServer and Connection: what a cookie-less phone reaches. */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../../src/index.ts'
import { botCallbackPath } from '../../src/bots/types.ts'
import { generateVapidKeys } from '../../src/push/keys.ts'

// The plugin's only workspace value import; the checkout's source graph does
// not transform under this config, and bots are outside this spec's subject.
vi.mock('@deepseek-ai/dsh-llm', () => ({ createUserMessage: () => ({ role: 'user', content: [] }) }))

const SECRET = 's'.repeat(43)
const PWA_PATHS = ['/pocket.webmanifest', '/pocket-sw.js', '/pocket-icon.svg'] as const

/** Mount the real listener, Connection, and the plugin; answer with its origin. */
async function mounted(): Promise<{ origin: string; ctx: Context; close: () => Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), 'pocket-admission-'))
  await mkdir(join(home, 'pocket'), { recursive: true })
  // Seeding the VAPID pair keeps activation read-only, so teardown cannot race a key write.
  await writeFile(join(home, 'pocket', 'keys.json'), JSON.stringify(await generateVapidKeys()))
  const ctx = new Context()
  ctx.provide('dshHomePath', () => home)
  ctx.provide('agents', {})
  ctx.provide('sessions', {})
  ctx.provide('sessionController', {})
  // Connection validates its image-body headroom off this view; pocket reads no image paths here.
  ctx.provide('attachments', { imageLimits: { maxMessageImageBytes: 5 * 1024 * 1024 } })
  ctx.provide('webStartup', { host: '127.0.0.1', port: 3080 })
  ctx.provide('connection.tokenLogin', {
    authenticatedUrl: (base: string) => `${base}?token=launch`,
    mintOneTimeLoginUrl: (base: string) => `${base}?token=once`,
  })
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(Connection).await()
  await ctx.plugin({ inject: [...inject], apply }).await()
  return {
    origin: ctx.webServer.getOrigin(),
    ctx,
    close: async () => {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}

describe('pocket route admission', () => {
  it('serves the pairing page and a ticket to a cookie-less phone', async () => {
    const pocket = await mounted()
    try {
      const page = await fetch(`${pocket.origin}/pocket-pair`)
      expect(page.status).toBe(200)
      expect(await page.text()).toContain('<!doctype html>')

      const ticket = await fetch(`${pocket.origin}/pocket-pair/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'ticket-1', secret: SECRET }),
      })
      expect(ticket.status).toBe(200)
      expect(JSON.parse(await ticket.text()) as { code?: string })
        .toMatchObject({ code: expect.stringMatching(/^[2-9A-HJ-NP-Z]{8}$/u) })
    } finally {
      await pocket.close()
    }
  })

  it('serves the PWA assets and reaches the bot callbacks without a session', async () => {
    const pocket = await mounted()
    try {
      for (const path of PWA_PATHS) {
        const response = await fetch(`${pocket.origin}${path}`)
        expect(response.status, path).toBe(200)
      }
      for (const channel of ['wechat', 'whatsapp'] as const) {
        const callback = await fetch(`${pocket.origin}${botCallbackPath(channel)}`)
        // Unconfigured is the handler's own answer; admission no longer stands in front of it.
        expect(callback.status, channel).toBe(404)
        expect(await callback.text()).toBe('not configured')
      }
    } finally {
      await pocket.close()
    }
  })

  it('still refuses a route registered without a policy', async () => {
    const pocket = await mounted()
    try {
      // The webserver default that produced the report: a route without `auth` demands a session.
      pocket.ctx.webServer.register({
        kind: 'exact',
        path: '/no-policy',
        handler: (_req, res) => { res.writeHead(200); res.end() },
      })
      const response = await fetch(`${pocket.origin}/no-policy`)
      expect(response.status).toBe(401)
    } finally {
      await pocket.close()
    }
  })
})

/**
 * The curator settings routes: the read answers the live volatile values, the
 * settings revision, and the row states; the apply route validates its body,
 * lands the operator edit through the settings service, and maps every
 * refusal onto the wire failure vocabulary. The settings service here is a
 * recording stub — committing a volatile edit through the real loader is that
 * package's own tested behavior.
 */

import { Context, type Fiber } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import TimerPlugin from '@deepseek-ai/cordis-plugin-timer'
import PrismCoreService from '../src/index.ts'
import * as web from '../src/web.ts'

/** One route answer as the browser receives it. */
interface Answer {
  readonly status: number
  readonly body: Record<string, unknown>
}

/** The mounted deployment: the recording registry, the core service, the stub settings. */
interface WebHarness {
  readonly ctx: Context
  readonly webFiber: Fiber
  /** Every settings.update receipt, in order; a scripted failure marks its receipt's mode. */
  readonly updates: { ns: string; patch: Record<string, unknown>; expected: number | undefined; mode?: string }[]
  /** Fail the next update with the settings-conflict message. */
  conflictNext(): void
  /** Fail the next update with the not-volatile message. */
  nonVolatileNext(): void
  /** Fail the next update with an unrelated message. */
  sealedNext(): void
  /** Fail the next describe with an unrelated message. */
  sealDescribeNext(): void
  /** Drop every descriptor, as when the namespace is not configurable. */
  hideDescriptor(): void
  /** Bump the descriptor revision once. */
  bumpRevision(): void
  /** Send one request body to a route and read its envelope. */
  readonly post: (endpoint: string, body: string) => Promise<Answer>
}

/** Roots the current case mounted, disposed after it. */
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

/**
 * Mount the core service and the browser half over a recording Connection
 * registry and a recording settings stub.
 * @param config - the core service's config row.
 * @returns the mounts a case drives and disposes.
 */
async function webHarness(config: Record<string, unknown> = { curatorHour: 5 }): Promise<WebHarness> {
  const ctx = new Context()
  roots.push(ctx)
  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.set(route.path, route)
        return async () => { routes.delete(route.path) }
      },
    },
  })
  ctx.provide('webServer', { register: () => () => {} })

  const descriptors = [{ ns: 'prism-core', revision: 3 }]
  const updates: { ns: string; patch: Record<string, unknown>; expected: number | undefined; mode?: string }[] = []
  const failures: { conflict?: boolean; nonVolatile?: boolean; sealed?: boolean; describe?: boolean } = {}
  ctx.provide('settings', {
    describe: () => {
      if (failures.describe === true) {
        failures.describe = false
        throw new Error('descriptor store sealed')
      }
      return descriptors.map(descriptor => ({ ...descriptor }))
    },
    async update(ns: string, patch: object, expected?: number) {
      // One receipt per call, and each scripted failure applies to exactly one call.
      const mode = failures.conflict === true ? 'conflict' : failures.nonVolatile === true ? 'nonVolatile' : failures.sealed === true ? 'sealed' : 'commit'
      failures.conflict = false
      failures.nonVolatile = false
      failures.sealed = false
      updates.push({ ns, patch: { ...patch }, expected, ...(mode === 'commit' ? {} : { mode }) })
      if (mode === 'conflict') throw new Error('settings namespace "prism-core" changed since it was read (expected revision 3, now 4)')
      if (mode === 'nonVolatile') throw new Error('Config field "curatorHour" is not volatile')
      if (mode === 'sealed') throw new Error('storage sealed')
      descriptors[0] = { ...descriptors[0]!, revision: descriptors[0]!.revision + 1 }
    },
  })

  // The kernel timer the service's post-boot re-read arms through.
  await ctx.plugin(TimerPlugin)
  await ctx.plugin(PrismCoreService, config)
  const webFiber = ctx.plugin({ name: web.name, inject: [...web.inject], apply: web.apply })
  await webFiber
  const post = async (endpoint: string, body: string): Promise<Answer> => {
    const route = routes.get(`/api/prism-core/${endpoint}`)
    if (route === undefined) return { status: 404, body: {} }
    const response = await route.fetch(new Request(`http://127.0.0.1/api/prism-core/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }))
    return { status: response.status, body: await response.json() as Record<string, unknown> }
  }
  return {
    ctx,
    webFiber,
    updates,
    conflictNext: () => { failures.conflict = true },
    nonVolatileNext: () => { failures.nonVolatile = true },
    sealedNext: () => { failures.sealed = true },
    sealDescribeNext: () => { failures.describe = true },
    hideDescriptor: () => { descriptors.length = 0 },
    bumpRevision: () => {
      descriptors[0] = { ...descriptors[0]!, revision: descriptors[0]!.revision + 1 }
    },
    post,
  }
}

describe('the settings read', () => {
  it('answers the live values, the revision, and both row states', async () => {
    const { post } = await webHarness()

    const answer = await post('settings', '{}')

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({
      ok: true,
      value: {
        enabled: true,
        hour: 5,
        wikiAutoReview: false,
        wikiPromotion: true,
        revision: 3,
        rows: [
          { title: 'Prism memory curator', state: 'unavailable (no schedule service)' },
          { title: 'Prism wiki curator', state: 'unavailable (no schedule service)' },
        ],
      },
    })
  })

  it('answers the disabled switch and bumped revision after the loader moved', async () => {
    const harness = await webHarness({ curatorEnabled: false })
    harness.bumpRevision()

    const answer = await harness.post('settings', '{}')

    expect(answer.body).toMatchObject({ ok: true, value: { enabled: false, hour: 4, revision: 4 } })
  })

  it('answers revision zero when the namespace carries no descriptor', async () => {
    const harness = await webHarness()
    harness.hideDescriptor()

    const answer = await harness.post('settings', '{}')

    expect(answer.body).toMatchObject({ ok: true, value: { revision: 0 } })
  })

  it('refuses a body that carries fields', async () => {
    const { post } = await webHarness()

    const answer = await post('settings', '{"hour":7}')

    expect(answer.body).toMatchObject({ ok: false, error: { code: 'prism-core/invalid-body' } })
  })

  it('treats an empty body as the plain read and unreadable JSON as a refusal', async () => {
    const { post } = await webHarness()

    const empty = await post('settings', '')
    const garbage = await post('settings', '{not json')

    expect(empty.body).toMatchObject({ ok: true, value: { hour: 5 } })
    expect(garbage.body).toMatchObject({ ok: false, error: { code: 'prism-core/invalid-body' } })
  })

  it('answers the failure envelope when the read itself throws', async () => {
    const harness = await webHarness()
    harness.sealDescribeNext()

    const answer = await harness.post('settings', '{}')

    expect(answer.body).toMatchObject({ ok: false, error: { code: 'prism-core/settings-failed', message: 'descriptor store sealed' } })
  })
})

describe('the settings apply', () => {
  it('lands the operator edit through the settings service and answers fresh values', async () => {
    const harness = await webHarness()

    const answer = await harness.post('settings-apply', '{"hour":7,"wikiAutoReview":true,"expectedRevision":3}')

    expect(harness.updates).toEqual([{ ns: 'prism-core', patch: { curatorHour: 7, wikiAutoReview: true }, expected: 3 }])
    expect(answer.body).toMatchObject({ ok: true, value: { revision: 4 } })
  })

  it('lands the enabled switch alone and a promotion switch alone', async () => {
    const harness = await webHarness()

    const off = await harness.post('settings-apply', '{"enabled":false,"expectedRevision":3}')
    const promotion = await harness.post('settings-apply', '{"wikiPromotion":false,"expectedRevision":3}')

    expect(harness.updates[0]).toEqual({ ns: 'prism-core', patch: { curatorEnabled: false }, expected: 3 })
    expect(harness.updates[1]).toEqual({ ns: 'prism-core', patch: { wikiPromotion: false }, expected: 3 })
    expect(off.body).toMatchObject({ ok: true })
    expect(promotion.body).toMatchObject({ ok: true })
  })

  it('refuses an empty change, a stale revision, a non-volatile field, and an unrelated failure', async () => {
    const harness = await webHarness()

    const empty = await harness.post('settings-apply', '{"expectedRevision":3}')
    harness.conflictNext()
    const conflict = await harness.post('settings-apply', '{"hour":7,"expectedRevision":3}')
    harness.nonVolatileNext()
    const nonVolatile = await harness.post('settings-apply', '{"hour":7,"expectedRevision":3}')
    harness.sealedNext()
    const sealed = await harness.post('settings-apply', '{"hour":7,"expectedRevision":3}')

    expect(empty.body).toMatchObject({ ok: false, error: { code: 'prism-core/invalid-body' } })
    expect(conflict.body).toMatchObject({ ok: false, error: { code: 'prism-core/conflict' } })
    expect(nonVolatile.body).toMatchObject({ ok: false, error: { code: 'prism-core/not-configurable' } })
    expect(sealed.body).toMatchObject({ ok: false, error: { code: 'prism-core/settings-failed' } })
  })

  it('refuses a body outside the apply vocabulary', async () => {
    const harness = await webHarness()

    const answer = await harness.post('settings-apply', '{"hour":99,"expectedRevision":3}')

    expect(answer.body).toMatchObject({ ok: false, error: { code: 'prism-core/invalid-body' } })
  })
})

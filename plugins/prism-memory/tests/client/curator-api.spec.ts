/**
 * The curator settings client: envelope narrowing, request paths, and the
 * failures the patrol panel reports when the Host answers something this
 * bundle cannot read.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CuratorSettingsValue } from '@prism/prism-core'
import { createCuratorApi, CuratorRequestError, type CuratorApi } from '../../src/client/curator-api.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** One settings read the stub answers with. */
function settingsValue(overrides: Partial<CuratorSettingsValue> = {}): CuratorSettingsValue {
  return {
    enabled: true,
    hour: 5,
    wikiAutoReview: false,
    wikiPromotion: false,
    revision: 3,
    rows: [{ title: 'Prism memory curator', state: 'active' }],
    ...overrides,
  }
}

/** Serialize one OK envelope. */
function okEnvelope(value: unknown): string {
  return JSON.stringify({ ok: true, value })
}

/** Serialize one refusal envelope. */
function errorEnvelope(code: string, message: string): string {
  return JSON.stringify({ ok: false, error: { code, message } })
}

/** The URL one fetch stub call addressed. */
function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

/** One api over a fetch that answers `payload`, recording every request. */
function apiAnswering(
  payload: string | ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>),
): { readonly api: CuratorApi; readonly calls: { url: string; body: unknown }[] } {
  const calls: { url: string; body: unknown }[] = []
  const answer = typeof payload === 'string'
    ? async (): Promise<Response> => new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } })
    : payload
  const stub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: urlOf(input),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    })
    return answer(input, init)
  })
  vi.stubGlobal('fetch', stub)
  return { api: createCuratorApi(), calls }
}

describe('the curator settings client', () => {
  it('posts the document-relative read and apply routes with their bodies', async () => {
    const answer = async (): Promise<Response> => Response.json({ ok: true, value: settingsValue() })
    const { api, calls } = apiAnswering(answer)

    await api.read()
    await api.apply({ hour: 7, expectedRevision: 3 })

    expect(calls).toEqual([
      { url: 'api/prism-core/settings', body: {} },
      { url: 'api/prism-core/settings-apply', body: { hour: 7, expectedRevision: 3 } },
    ])
  })

  it('forwards the caller abort signal', async () => {
    const signals: (AbortSignal | undefined)[] = []
    const { api } = apiAnswering(async (_input, init) => {
      signals.push(init?.signal ?? undefined)
      return Response.json({ ok: true, value: settingsValue() })
    })
    const controller = new AbortController()

    await api.read(controller.signal)

    expect(signals).toEqual([controller.signal])
  })

  it('narrows a well-formed answer', async () => {
    const { api } = apiAnswering(okEnvelope(settingsValue({ hour: 9, rows: [{ title: 'row', state: 'active' }] })))

    const value = await api.read()

    expect(value).toEqual(settingsValue({ hour: 9, rows: [{ title: 'row', state: 'active' }] }))
  })

  it('coerces a malformed settings value to its empty reading', async () => {
    const scalar = apiAnswering(okEnvelope({ hour: 'late', rows: [{ title: 5, state: 7 }] })).api
    expect(await scalar.read()).toEqual(settingsValue({
      enabled: false,
      hour: 0,
      wikiAutoReview: false,
      wikiPromotion: false,
      revision: 0,
      rows: [{ title: '', state: '' }],
    }))

    const absent = apiAnswering(okEnvelope({ enabled: 'yes', hour: 'late', rows: 'none' })).api
    expect((await absent.read()).rows).toEqual([])

    const outOfRange = apiAnswering(okEnvelope({ hour: 99, rows: [null] })).api
    expect(await outOfRange.read()).toMatchObject({ hour: 0, rows: [{ title: '', state: '' }] })
  })

  it('refuses an answer whose envelope is not an object', async () => {
    const scalar = apiAnswering('42').api
    await expect(scalar.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })
  })

  it('names a network failure, an unreadable answer, and a non-envelope body', async () => {
    const failing = apiAnswering(async () => { throw new Error('socket closed') }).api
    await expect(failing.read()).rejects.toMatchObject({ code: 'prism-core/network' })

    const thrown = apiAnswering(async () => { throw 'raw socket refusal' }).api
    await expect(thrown.read()).rejects.toMatchObject({ code: 'prism-core/network', message: 'raw socket refusal' })

    const binary = apiAnswering('not json at all').api
    await expect(binary.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })

    const plain = apiAnswering(JSON.stringify({ unexpected: true })).api
    await expect(plain.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })
  })

  it('names a value that is not an object and forwards a refusal code', async () => {
    const scalar = apiAnswering(okEnvelope(42)).api
    await expect(scalar.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })

    const refused = apiAnswering(errorEnvelope('prism-core/conflict', 'moved on')).api
    const failure = await refused.apply({ expectedRevision: 3 }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CuratorRequestError)
    expect(failure).toMatchObject({ code: 'prism-core/conflict', message: 'moved on' })
  })
})

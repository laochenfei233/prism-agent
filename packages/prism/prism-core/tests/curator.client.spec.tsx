// @vitest-environment jsdom
/**
 * The Curator settings section, driven through the real component and the
 * real dictionaries over a stubbed fetch: the load failure degradation, the
 * loaded form, a dirty save, the conflict reload, and a plain apply failure.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, type RenderResult } from '@testing-library/react'
import type { CuratorSettingsValue } from '../src/web-contract.ts'
import { createCuratorApi, type CuratorApi } from '../src/client/curator/api.ts'
import { CuratorSection, type CuratorSectionProps } from '../src/client/curator/CuratorSection.tsx'
import { en, type CuratorLocaleKey } from '../src/client/curator/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Translate with the English dictionary, interpolating `{param}` slots. */
function translate(key: CuratorLocaleKey, params?: Record<string, string | number>): string {
  return (en[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** Render the section with the seat's translator and nothing else bound. */
function renderSection(): RenderResult {
  const props = { t: translate } as CuratorSectionProps
  return render(<CuratorSection {...props} />)
}

/** The section's save button, queried through the rendered container. */
function saveButtonOf(rendered: RenderResult): HTMLButtonElement {
  const button = rendered.container.querySelector<HTMLButtonElement>('button[data-variant="primary"]')
  if (button === null) throw new Error('the section rendered no save button')
  return button
}

/** One settings read the stub fetch answers with. */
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

/** Serialize one OK envelope; the payload is loose JSON, not the settings type. */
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

/**
 * Stub the global fetch: reads answer `readValue` or, when `readError` is set,
 * its refusal; applies answer `applyValue` or, when `applyError` is set, its
 * refusal.
 */
function stubFetch(
  readValue: CuratorSettingsValue,
  applyValue?: CuratorSettingsValue,
  applyError?: { code: string; message: string },
  readError?: { code: string; message: string },
): ReturnType<typeof vi.fn> {
  const stub = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const apply = urlOf(input).endsWith('settings-apply')
    const failure = apply ? applyError : readError
    const answered = apply && applyValue !== undefined ? applyValue : readValue
    const payload = failure !== undefined ? errorEnvelope(failure.code, failure.message) : okEnvelope(answered)
    return new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', stub)
  return stub
}

/** Whether one stubbed call addressed an endpoint. */
function calledEndpoint(stub: ReturnType<typeof vi.fn>, endpoint: string): boolean {
  return stub.mock.calls.some(call => urlOf(call[0] as RequestInfo | URL).endsWith(`api/prism-core/${endpoint}`))
}

/** The JSON body of the one call that addressed an endpoint. */
function bodyOf(stub: ReturnType<typeof vi.fn>, endpoint: string): Record<string, unknown> {
  const call = stub.mock.calls.find(entry => urlOf(entry[0] as RequestInfo | URL).endsWith(`api/prism-core/${endpoint}`))
  return JSON.parse((call?.[1] as { body: string }).body) as Record<string, unknown>
}

/** Wait until one notice text renders. */
async function waitNotice(text: string): Promise<void> {
  await waitFor(() => {
    expect(screen.getByText(text)).toBeDefined()
  })
}

describe('the Curator section', () => {
  it('renders the loaded form with the live values and the row states', async () => {
    stubFetch(settingsValue())
    renderSection()

    const hour = await screen.findByDisplayValue('5')
    expect(hour).toBeDefined()
    expect(screen.getByText(translate('rowsTitle'))).toBeDefined()
    expect(screen.getByText('Prism memory curator')).toBeDefined()
    expect(screen.getByRole('checkbox', { name: /Enable the daily passes/, checked: true })).toBeDefined()
    expect(screen.getByRole('checkbox', { name: /Dispatch lint reviews automatically/, checked: false })).toBeDefined()
    expect(screen.getByRole('checkbox', { name: /Promote memory claims/, checked: false })).toBeDefined()
  })

  it('degrades to one actionable line on a load failure', async () => {
    stubFetch(settingsValue(), undefined, undefined, { code: 'prism-core/settings-failed', message: 'storage sealed' })
    renderSection()

    expect(await screen.findByText(translate('loadFailed', { reason: 'storage sealed' }))).toBeDefined()
    expect(screen.queryByText(translate('rowsTitle'))).toBeNull()
  })

  it('keeps the save disabled until a field changes', async () => {
    const stub = stubFetch(settingsValue())
    const rendered = renderSection()

    await screen.findByDisplayValue('5')
    expect(saveButtonOf(rendered).disabled).toBe(true)
    expect(calledEndpoint(stub, 'settings-apply')).toBe(false)

    fireEvent.change(screen.getByDisplayValue('5'), { target: { value: '7' } })
    expect(saveButtonOf(rendered).disabled).toBe(false)
    expect(screen.getByText(translate('dirty'))).toBeDefined()
  })

  it('saves an hour change and the switches, then shows the saved notice', async () => {
    const stub = stubFetch(settingsValue(), settingsValue({ hour: 7, wikiAutoReview: true, wikiPromotion: true, revision: 4 }))
    const rendered = renderSection()

    await screen.findByDisplayValue('5')
    fireEvent.change(screen.getByDisplayValue('5'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Dispatch lint reviews automatically/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Promote memory claims/ }))
    fireEvent.click(screen.getByText(translate('save')))

    await waitNotice(translate('saved'))
    expect(bodyOf(stub, 'settings-apply')).toEqual({
      hour: 7,
      wikiAutoReview: true,
      wikiPromotion: true,
      expectedRevision: 3,
    })
    expect(saveButtonOf(rendered).disabled).toBe(true)
  })

  it('turns the daily passes off with the enabled switch alone', async () => {
    const stub = stubFetch(settingsValue(), settingsValue({ enabled: false, revision: 4 }))
    renderSection()

    await screen.findByDisplayValue('5')
    fireEvent.click(screen.getByRole('checkbox', { name: /Enable the daily passes/ }))
    fireEvent.click(screen.getByText(translate('save')))

    await waitNotice(translate('saved'))
    expect(bodyOf(stub, 'settings-apply')).toEqual({ enabled: false, expectedRevision: 3 })
  })

  it('saves a switch alone and omits the untouched hour', async () => {
    const stub = stubFetch(settingsValue(), settingsValue({ wikiPromotion: true, revision: 4 }))
    renderSection()

    await screen.findByDisplayValue('5')
    fireEvent.click(screen.getByRole('checkbox', { name: /Promote memory claims/ }))
    fireEvent.click(screen.getByText(translate('save')))

    await waitNotice(translate('saved'))
    expect(bodyOf(stub, 'settings-apply')).toEqual({ wikiPromotion: true, expectedRevision: 3 })
  })

  it('reloads the current values and reports the failure on a stale revision', async () => {
    const stub = stubFetch(settingsValue(), undefined, {
      code: 'prism-core/conflict',
      message: 'the settings changed since this page read them; reload and try again',
    })
    renderSection()

    await screen.findByDisplayValue('5')
    fireEvent.change(screen.getByDisplayValue('5'), { target: { value: '7' } })
    fireEvent.click(screen.getByText(translate('save')))

    await waitNotice(translate('applyFailed', { reason: 'the settings changed since this page read them; reload and try again' }))
    // The conflict reloaded the form: the read was answered twice.
    expect(calledEndpoint(stub, 'settings')).toBe(true)
    expect(screen.getByDisplayValue('5')).toBeDefined()
  })

  it('reports a plain apply failure without reloading', async () => {
    stubFetch(settingsValue(), undefined, { code: 'prism-core/settings-failed', message: 'storage sealed' })
    renderSection()

    await screen.findByDisplayValue('5')
    fireEvent.change(screen.getByDisplayValue('5'), { target: { value: '7' } })
    fireEvent.click(screen.getByText(translate('save')))

    await waitNotice(translate('applyFailed', { reason: 'storage sealed' }))
    expect(screen.getByDisplayValue('7')).toBeDefined()
  })
})

describe('the curator api narrowing', () => {
  /** One api over a fetch that answers `payload`. */
  function apiAnswering(payload: string | ((input: RequestInfo | URL) => Promise<Response>)): CuratorApi {
    const stub = typeof payload === 'string'
      ? async (): Promise<Response> => new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } })
      : payload
    vi.stubGlobal('fetch', vi.fn(stub))
    return createCuratorApi()
  }

  it('narrows a well-formed answer', async () => {
    const api = apiAnswering(okEnvelope(settingsValue({ hour: 9, rows: [{ title: 'row', state: 'active' }] })))

    const value = await api.read()

    expect(value).toEqual(settingsValue({ hour: 9, rows: [{ title: 'row', state: 'active' }] }))
  })

  it('coerces a malformed settings value to its empty reading', async () => {
    const api = apiAnswering(okEnvelope({ hour: 'late', rows: [{ title: 5, state: 7 }] }))

    const value = await api.read()

    expect(value).toEqual(settingsValue({ enabled: false, hour: 0, wikiAutoReview: false, wikiPromotion: false, revision: 0, rows: [{ title: '', state: '' }] }))

    const absent = apiAnswering(okEnvelope({ enabled: 'yes', hour: 'late', rows: 'none' }))
    expect((await absent.read()).rows).toEqual([])
  })

  it('refuses an answer whose envelope is not an object', async () => {
    const scalar = apiAnswering('42')
    await expect(scalar.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })
  })

  it('names a network failure, an unreadable answer, and a non-envelope body', async () => {
    const failing = apiAnswering(async () => { throw new Error('socket closed') })
    await expect(failing.read()).rejects.toMatchObject({ code: 'prism-core/network' })

    const thrown = apiAnswering(async () => { throw 'raw socket refusal' })
    await expect(thrown.read()).rejects.toMatchObject({ code: 'prism-core/network', message: 'raw socket refusal' })

    const binary = apiAnswering('not json at all')
    await expect(binary.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })

    const plain = apiAnswering(JSON.stringify({ unexpected: true }))
    await expect(plain.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })
  })

  it('names a value that is not an object and forwards a refusal code', async () => {
    const scalar = apiAnswering(okEnvelope(42))
    await expect(scalar.read()).rejects.toMatchObject({ code: 'prism-core/invalid-response' })

    const refused = apiAnswering(errorEnvelope('prism-core/conflict', 'moved on'))
    await expect(refused.apply({ expectedRevision: 3 })).rejects.toMatchObject({ code: 'prism-core/conflict', message: 'moved on' })
  })
})

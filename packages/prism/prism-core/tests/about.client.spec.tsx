// @vitest-environment jsdom
/**
 * The About settings section, driven through the real component and the real
 * dictionaries: the carrier-absent degradation, the update lifecycle states,
 * and the update-source selector.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { AboutSection, type AboutSectionProps } from '../src/client/about/AboutSection.tsx'
import { en, type AboutLocaleKey } from '../src/client/about/locales.ts'
import { apply, inject } from '../src/client/index.tsx'
import { en as curatorEn } from '../src/client/curator/locales.ts'
import type { AboutUpdateState, DesktopUpdateCarrier } from '../src/client/about/about-bridge.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (globalThis as { dshDesktop?: unknown }).dshDesktop
})

/** Translate with the English dictionary, interpolating `{param}` slots. */
function translate(key: AboutLocaleKey, params?: Record<string, string | number>): string {
  return (en[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** Render the section with the seat's translator and nothing else bound. */
function renderSection(): void {
  const props = { t: translate } as AboutSectionProps
  render(<AboutSection {...props} />)
}

/** One controllable update carrier wired the way the desktop shell injects it. */
function stubCarrier(initial: AboutUpdateState, options: { readonly withoutSetSources?: boolean; readonly withoutCheck?: boolean } = {}): {
  readonly state: { current: AboutUpdateState }
  readonly checks: { count: number }
  readonly installs: { count: number }
  readonly sources: { current: { readonly endpoints: readonly string[]; readonly defaultEndpoints: readonly string[] } | undefined }
  readonly persisted: (readonly string[])[]
  readonly failures: { check?: Error; setSources?: Error; open?: Error }
  push(next: AboutUpdateState): void
} {
  const state = { current: initial }
  const checks = { count: 0 }
  const installs = { count: 0 }
  const failures: { check?: Error; setSources?: Error; open?: Error } = {}
  const listeners = new Set<(update: AboutUpdateState) => void>()
  const sources = {
    current: {
      endpoints: ['https://cdn.xyern.com/prism-agent/latest.json'] as readonly string[],
      defaultEndpoints: [
        'https://cdn.xyern.com/prism-agent/latest.json',
        'https://github.com/laochenfei233/prism-agent/releases/latest/download/latest.json',
      ] as readonly string[],
    },
  }
  const persisted: (readonly string[])[] = []
  const carrier: DesktopUpdateCarrier = {
    status: () => Promise.resolve(state.current),
    open: () => {
      installs.count += 1
      const failure = failures.open
      if (failure !== undefined) return Promise.reject(failure)
      return Promise.resolve()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    check: () => {
      checks.count += 1
      const failure = failures.check
      if (failure !== undefined) return Promise.reject(failure)
      return Promise.resolve(state.current)
    },
    sources: () => Promise.resolve(sources.current),
    setSources: (endpoints) => {
      const failure = failures.setSources
      if (failure !== undefined) return Promise.reject(failure)
      persisted.push(endpoints)
      sources.current = { endpoints, defaultEndpoints: sources.current.defaultEndpoints }
      return Promise.resolve(sources.current)
    },
  }
  if (options.withoutSetSources === true) delete (carrier as { setSources?: unknown }).setSources
  if (options.withoutCheck === true) delete (carrier as { check?: unknown }).check
  ;(globalThis as { dshDesktop?: unknown }).dshDesktop = {
    protocolVersion: 1,
    updates: carrier,
  }
  return {
    state, checks, installs, sources, persisted, failures,
    push(next: AboutUpdateState): void {
      state.current = next
      listeners.forEach((listener) => { listener(next) })
    },
  }
}

describe('the About section without a carrier', () => {
  it('renders the identity, the project links, and the desktop-only line', () => {
    renderSection()
    expect(screen.getByRole('heading', { name: en.appName })).toBeTruthy()
    expect(screen.getByText('—')).toBeTruthy()
    expect(screen.getByText(en.tagline)).toBeTruthy()
    expect(screen.getByText(en.desktopOnly)).toBeTruthy()
    const links = screen.getAllByRole('link')
    expect(links.map(link => link.getAttribute('href')).every(href => href?.includes('laochenfei233/prism-agent'))).toBe(true)
  })
})

describe('the About section with a carrier', () => {
  it('offers the check, marks the up-to-date state, and renders the source selector', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '0.2.3-alpha.2' })
    renderSection()
    expect(await screen.findByText('0.2.3-alpha.2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.checkUpdate }))
    await vi.waitFor(() => { expect(carrier.checks.count).toBe(1) })
    expect(await screen.findByRole('button', { name: en.upToDate })).toBeTruthy()
    expect(await screen.findByText(en.sourceTitle)).toBeTruthy()
    expect(screen.getByText(en.sourcesMirrorHint)).toBeTruthy()
  })

  it('offers the install on an available update and shows the version hint', async () => {
    const carrier = stubCarrier({ phase: 'available', version: '1.2.3', currentVersion: '0.2.3' })
    renderSection()
    expect(await screen.findByText(translate('availableHint', { version: '1.2.3' }))).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: en.availableAction }))
    await vi.waitFor(() => { expect(carrier.installs.count).toBe(1) })
  })

  it('renders classified failure copy for the error phase', async () => {
    stubCarrier({ phase: 'error', failure: 'download-network' })
    renderSection()
    expect(await screen.findByText(en.failureDownloadNetwork)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.retry })).toBeTruthy()
  })

  it('renders the progress phases the phases own the button for', async () => {
    stubCarrier({ phase: 'downloading', percent: 40 })
    renderSection()
    expect(await screen.findByText(translate('downloadProgress', { percent: 40 }))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.checkUpdate })).toBeNull()

    cleanup()
    stubCarrier({ phase: 'downloading' })
    renderSection()
    expect(await screen.findByText(en.downloadIndeterminate)).toBeTruthy()

    cleanup()
    stubCarrier({ phase: 'installing' })
    renderSection()
    expect(await screen.findByText(en.installing)).toBeTruthy()

    cleanup()
    stubCarrier({ phase: 'ready' })
    renderSection()
    expect(await screen.findByText(en.ready)).toBeTruthy()
  })

  it('renders the last-check time once the snapshot lands', async () => {
    stubCarrier({ phase: 'idle', currentVersion: '1', lastCheck: 0 })
    renderSection()
    expect(await screen.findByText(translate('lastCheck', { time: new Date(0).toLocaleString() }))).toBeTruthy()
  })

  it('switches the source mode and persists the endpoint list', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' })
    renderSection()
    const selector = await screen.findByRole('button', { name: en.sourcesMirrorOption })
    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('option', { name: en.sourcesGithubOption }))
    await vi.waitFor(() => {
      const github = carrier.sources.current?.defaultEndpoints.find(endpoint => endpoint.includes('github.com'))
      expect(carrier.persisted).toEqual([[github]])
    })
  })

  it('adds, rejects, deduplicates, and removes custom endpoints', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' })
    carrier.sources.current = {
      endpoints: ['https://mirror.example.com/latest.json', 'https://github.com/laochenfei233/prism-agent/releases/latest/download/latest.json'],
      defaultEndpoints: carrier.sources.current?.defaultEndpoints ?? [],
    }
    renderSection()
    await screen.findAllByText(en.sourcesCustomHint)
    const add = screen.getByRole('button', { name: en.sourcesAdd })
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: 'not-a-url' } })
    fireEvent.click(add)
    expect(await screen.findByText(en.sourcesInvalid)).toBeTruthy()
    expect(carrier.persisted).toEqual([])

    fireEvent.change(input, { target: { value: 'https://mirror.example.com/latest.json' } })
    fireEvent.click(add)
    expect(carrier.persisted).toEqual([])

    fireEvent.change(input, { target: { value: 'https://backup.example.com/latest.json' } })
    fireEvent.click(add)
    await vi.waitFor(() => { expect(carrier.persisted).toHaveLength(1) })
    expect(carrier.persisted[0]?.filter(endpoint => endpoint.includes('backup.example.com'))).toHaveLength(1)

    const remove = await screen.findByRole('button', { name: en.sourcesRemove })
    fireEvent.click(remove)
    await vi.waitFor(() => { expect(carrier.persisted).toHaveLength(2) })
  })

  it('shows the checking state with a disabled button', async () => {
    stubCarrier({ phase: 'checking', currentVersion: '1' })
    renderSection()
    const button = await screen.findByRole('button', { name: en.checking })
    expect(button.hasAttribute('disabled')).toBe(true)
  })

  it('closes the source menu on escape and on an outside click', async () => {
    stubCarrier({ phase: 'idle', currentVersion: '1' })
    renderSection()
    const selector = await screen.findByRole('button', { name: en.sourcesMirrorOption })
    fireEvent.click(selector)
    expect(screen.getByRole('option', { name: en.sourcesGithubOption })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('option', { name: en.sourcesGithubOption })).toBeNull()
    fireEvent.click(selector)
    expect(screen.getByRole('option', { name: en.sourcesGithubOption })).toBeTruthy()
    fireEvent.click(document.body)
    expect(screen.queryByRole('option', { name: en.sourcesGithubOption })).toBeNull()
  })

  it('marks the check completed even when the carrier rejects it', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' })
      carrier.failures.check = new Error('carrier offline')
      renderSection()
      await screen.findByText('1')
      fireEvent.click(screen.getByRole('button', { name: en.checkUpdate }))
      expect(await screen.findByRole('button', { name: en.upToDate })).toBeTruthy()
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('swallows an install rejection into the console', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const carrier = stubCarrier({ phase: 'available', version: '1.2.3', currentVersion: '1' })
      carrier.failures.open = new Error('installer gone')
      renderSection()
      fireEvent.click(await screen.findByRole('button', { name: en.availableAction }))
      await vi.waitFor(() => { expect(errorSpy).toHaveBeenCalled() })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('retries the install from an error that followed an install action', async () => {
    const carrier = stubCarrier({ phase: 'available', version: '1.2.3', currentVersion: '1' })
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: en.availableAction }))
    await vi.waitFor(() => { expect(carrier.installs.count).toBe(1) })
    carrier.push({ phase: 'error', failure: 'install' })
    fireEvent.click(await screen.findByRole('button', { name: en.retry }))
    await vi.waitFor(() => { expect(carrier.installs.count).toBe(2) })
  })

  it('names the mirror and repository from the snapshot source facts', async () => {
    stubCarrier({
      phase: 'idle',
      currentVersion: '1',
      source: { host: 'cdn.xyern.com', repo: 'laochenfei233/prism-agent', releaseUrl: 'https://github.com/laochenfei233/prism-agent/releases' },
    })
    renderSection()
    expect(await screen.findByText(en.sourcesMirrorOption)).toBeTruthy()
    const links = await screen.findAllByRole('link')
    expect(links.some(link => link.getAttribute('href')?.includes('/releases'))).toBe(true)
    expect(links.some(link => link.getAttribute('href')?.includes('/issues'))).toBe(true)
  })

  it('keeps the custom editor usable without a persistence setter', async () => {
    stubCarrier({ phase: 'idle', currentVersion: '1' }, { withoutSetSources: true })
    renderSection()
    await screen.findByText(en.sourceTitle)
    // Without setSources the selector renders disabled; nothing throws.
    const selector = screen.getByRole('button', { name: en.sourcesMirrorOption })
    expect(selector.hasAttribute('disabled')).toBe(true)
  })

  it('surfaces a persistence rejection as a note', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' })
    renderSection()
    const selector = await screen.findByRole('button', { name: en.sourcesMirrorOption })
    carrier.failures.setSources = new Error('storage closed')
    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('option', { name: en.sourcesGithubOption }))
    expect(await screen.findByText(/storage closed/)).toBeTruthy()
  })

  it('degrades an old shell without the additive check to the install flow', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' }, { withoutCheck: true })
    // The component resolves `check` at click time; without it the check
    // degrades to `open`, whose install flow re-checks first.
    renderSection()
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: en.checkUpdate }))
    await vi.waitFor(() => { expect(carrier.installs.count).toBe(1) })
  })

  it('renders the hint and failure copy for snapshots without those fields', async () => {
    stubCarrier({ phase: 'available' })
    renderSection()
    await screen.findByRole('button', { name: en.availableAction })
    expect(document.querySelector('.pa-hint')?.textContent).toContain('Version')
    expect(document.querySelector('.pa-hint')?.textContent).toContain('is available')

    cleanup()
    stubCarrier({ phase: 'error' })
    renderSection()
    await screen.findByRole('button', { name: en.retry })
    expect(document.querySelector('.pa-hint')?.textContent).toBe(en.failureCheck)
  })

  it('shows the repository line in the custom mode and removes a custom endpoint', async () => {
    const carrier = stubCarrier({
      phase: 'idle',
      currentVersion: '1',
      source: { host: 'backup.example.com', repo: 'laochenfei233/prism-agent', releaseUrl: 'https://github.com/laochenfei233/prism-agent/releases' },
    })
    const seedSources = carrier.sources.current
    if (seedSources === undefined) throw new Error('the carrier lost its source list')
    carrier.sources.current = {
      endpoints: [
        'https://backup.example.com/latest.json',
        'https://mirror.example.com/latest.json',
        'https://github.com/laochenfei233/prism-agent/releases/latest/download/latest.json',
      ],
      defaultEndpoints: seedSources.defaultEndpoints,
    }
    renderSection()
    await screen.findAllByText(en.sourcesCustomHint)
    expect(screen.getByText('backup.example.com')).toBeTruthy()
    const add = screen.getByRole('button', { name: en.sourcesAdd })
    // An empty draft is a no-op.
    fireEvent.click(add)
    expect(carrier.persisted).toEqual([])
    const removes = await screen.findAllByRole('button', { name: en.sourcesRemove })
    const firstRemove = removes[0]
    if (firstRemove === undefined) throw new Error('no remove button rendered')
    fireEvent.click(firstRemove)
    await vi.waitFor(() => { expect(carrier.persisted).toHaveLength(1) })
    expect(carrier.persisted[0]?.filter(endpoint => endpoint.includes('backup.example.com'))).toHaveLength(0)
    expect(carrier.persisted[0]?.filter(endpoint => endpoint.includes('mirror.example.com'))).toHaveLength(1)
  })
})

describe('the client half', () => {
  it('declares only the services it uses', () => {
    expect(inject).toEqual(['slots', 'locale'])
  })

  it('registers the About section, its icon, and the whale once the slots are declared', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const slots = ctx.get('slots') as SlotRegistry
    const dispose = slots.register({
      name: 'root',
      children: Object.fromEntries([
        'settings.section',
        'settings.section.icon',
        'conversation.hero.frame',
        'sidebar.brand.mark',
        'sidebar.brand.name',
      ].map(name => [name, { kind: name === 'conversation.hero.frame' ? 'hoc' : 'list', scope: 'root' }])),
    } as never, () => null)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const [section] = slots.entries('settings.section')
    expect(section?.options.id).toBe('about')
    expect(slots.entries('settings.section.icon').at(0)?.options.id).toBe('about')
    expect(slots.entries('conversation.hero.frame').at(0)?.options.id).toBe('pixel-whale')
    // The label and icon read the section's own dictionaries.
    const label = section?.options.label as (() => string) | undefined
    expect(label?.()).toBe(en.nav)
    const iconEntry = slots.entries('settings.section.icon').at(0)
    if (iconEntry !== undefined) {
      const icon = iconEntry.component as ((props: { size: number; active: boolean }) => ReactNode) | undefined
      const rendered = render(icon?.({ size: 16, active: false }) ?? null)
      expect(rendered.container.querySelector('svg')).toBeTruthy()
      rendered.unmount()
    }
    dispose()
    expect(slots.entries('settings.section')).toHaveLength(0)
  })

  it('registers the Curator section and its icon beside the About page', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const slots = ctx.get('slots') as SlotRegistry
    const dispose = slots.register({
      name: 'root',
      children: Object.fromEntries([
        'settings.section',
        'settings.section.icon',
      ].map(name => [name, { kind: 'list', scope: 'root' }])),
    } as never, () => null)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const curator = slots.entries('settings.section').find(row => row.options.id === 'curator')
    expect(curator?.options.order).toBe(96)
    const label = curator?.options.label as (() => string) | undefined
    expect(label?.()).toBe(curatorEn.nav)

    const iconEntry = slots.entries('settings.section.icon').find(row => row.options.id === 'curator')
    const icon = iconEntry?.component as ((props: { size: number; active: boolean }) => ReactNode) | undefined
    const rendered = render(icon?.({ size: 16, active: false }) ?? null)
    expect(rendered.container.querySelector('svg')).toBeTruthy()
    rendered.unmount()
    dispose()
  })
})

describe('mode picks and startup rejections', () => {
  it('persists the defaults when the mirror mode is re-picked', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' })
    renderSection()
    const selector = await screen.findByRole('button', { name: en.sourcesMirrorOption })
    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('option', { name: en.sourcesMirrorOption }))
    await vi.waitFor(() => { expect(carrier.persisted).toHaveLength(1) })
    expect(carrier.persisted[0]).toEqual(carrier.sources.current?.defaultEndpoints)
  })

  it('opens in the custom mode with the editor and re-picks custom without persisting', async () => {
    const carrier = stubCarrier({ phase: 'idle', currentVersion: '1' })
    carrier.sources.current = {
      endpoints: ['https://backup.example.com/latest.json', 'https://github.com/laochenfei233/prism-agent/releases/latest/download/latest.json'],
      defaultEndpoints: carrier.sources.current?.defaultEndpoints ?? [],
    }
    renderSection()
    await screen.findAllByText(en.sourcesCustomHint)
    expect(screen.getByPlaceholderText(en.sourcesAddPlaceholder)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.sourcesCustomOption }))
    fireEvent.click(screen.getByRole('option', { name: en.sourcesCustomOption }))
    // A custom re-pick only re-enters editing; nothing is persisted.
    expect(await screen.findByPlaceholderText(en.sourcesAddPlaceholder)).toBeTruthy()
    expect(carrier.persisted).toEqual([])
  })

  it('reports an unavailable status or source read through the console', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const listeners = new Set<(state: AboutUpdateState) => void>()
      const carrier: DesktopUpdateCarrier = {
        status: () => Promise.reject(new Error('status channel gone')),
        open: () => Promise.resolve(),
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        sources: () => Promise.reject(new Error('sources channel gone')),
      }
      ;(globalThis as { dshDesktop?: unknown }).dshDesktop = { protocolVersion: 1, updates: carrier }
      renderSection()
      await vi.waitFor(() => { expect(errorSpy).toHaveBeenCalledTimes(2) })
      expect(errorSpy.mock.calls.some(call => String(call[0]).includes('update status unavailable'))).toBe(true)
      expect(errorSpy.mock.calls.some(call => String(call[0]).includes('update sources unavailable'))).toBe(true)
    } finally {
      errorSpy.mockRestore()
    }
  })
})

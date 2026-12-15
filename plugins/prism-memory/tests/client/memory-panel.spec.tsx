// @vitest-environment jsdom
/**
 * The memory page's view tabs and the daily patrol panel, driven through the
 * real components and dictionaries with an injected face.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CuratorSettingsApplyRequest, CuratorSettingsValue } from '@prism/prism-core'
import type { MemoryPanelFace } from '../../src/client/api.ts'
import { CuratorRequestError } from '../../src/client/curator-api.ts'
import type { Translate } from '../../src/client/locales.ts'
import { en } from '../../src/client/locales.ts'
import { MemoryPanel } from '../../src/client/MemoryPanel.tsx'
import { PatrolPanel } from '../../src/client/PatrolPanel.tsx'
import type { MemoryOverview, MemoryRow } from '../../src/web-contract.ts'

afterEach(() => {
  cleanup()
})

/** Translate with the English dictionary, interpolating `{param}` slots. */
const translate: Translate = (key, params) => (en[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))

/** One complete stored row. */
function row(): MemoryRow {
  return {
    id: 'mem_00000000-0000-4000-8000-000000000000',
    layer: 'fact',
    kind: 'fact',
    scope: 'global',
    status: 'active',
    text: 'the domain stays at version 1',
    tags: ['domain'],
    confidence: 1,
    createdAt: '2026-10-05T00:00:00.000Z',
    dueAt: null,
    expiresAt: null,
    sessionId: null,
  }
}

/** One overview answer with a single live record. */
function overview(): MemoryOverview {
  return {
    counts: { total: 1, byStatus: { active: 1 }, byLayer: { fact: 1 } },
    pending: [],
    recent: [row()],
  }
}

/** One settings read the panel renders. */
function settingsValue(overrides: Partial<CuratorSettingsValue> = {}): CuratorSettingsValue {
  return {
    enabled: true,
    hour: 5,
    wikiAutoReview: false,
    wikiPromotion: false,
    revision: 3,
    rows: [
      { title: 'Prism memory curator', state: 'active' },
      { title: 'Prism wiki curator', state: 'active' },
    ],
    ...overrides,
  }
}

/** The full page face with inert memory operations and scripted curator calls. */
function pageFace(overrides: Partial<MemoryPanelFace> = {}): MemoryPanelFace {
  return {
    load: vi.fn(async () => overview()),
    search: vi.fn(async () => [] as readonly MemoryRow[]),
    remember: vi.fn(async () => ({ row: row(), outcome: 'created' as const, duplicates: [] })),
    review: vi.fn(async () => row()),
    edit: vi.fn(async () => row()),
    retire: vi.fn(async () => row()),
    readCurator: vi.fn(async () => settingsValue()),
    applyCurator: vi.fn(async () => settingsValue()),
    ...overrides,
  }
}

/** Render the patrol panel with a scripted read and apply. */
function renderPatrol(overrides: Partial<Pick<MemoryPanelFace, 'readCurator' | 'applyCurator'>> = {}) {
  const readCurator = vi.fn<MemoryPanelFace['readCurator']>(async () => settingsValue())
  const applyCurator = vi.fn<MemoryPanelFace['applyCurator']>(async () => settingsValue())
  if (overrides.readCurator !== undefined) readCurator.mockImplementation(overrides.readCurator)
  if (overrides.applyCurator !== undefined) applyCurator.mockImplementation(overrides.applyCurator)
  render(<PatrolPanel readCurator={readCurator} applyCurator={applyCurator} t={translate} />)
  return { readCurator, applyCurator }
}

describe('the memory page tabs', () => {
  it('opens on the records tab and reads curator settings only when the patrol tab opens', async () => {
    const readCurator = vi.fn<MemoryPanelFace['readCurator']>(async () => settingsValue())
    render(<MemoryPanel {...pageFace({ readCurator })} t={translate} />)

    expect(screen.getByRole('tab', { name: en.tabRecords }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText(row().text)).toBeDefined()
    expect(readCurator).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: en.tabPatrol }))
    expect(await screen.findByRole('heading', { name: en.patrolTitle })).toBeDefined()
    expect(readCurator).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('tab', { name: en.tabRecords }))
    expect(screen.getByPlaceholderText(en.searchHint)).toBeDefined()

    fireEvent.click(screen.getByRole('tab', { name: en.tabPatrol }))
    expect(await screen.findByRole('heading', { name: en.patrolTitle })).toBeDefined()
    expect(readCurator).toHaveBeenCalledTimes(2)
  })
})

describe('the patrol panel', () => {
  it('shows a loading line until the first read resolves', () => {
    renderPatrol({ readCurator: () => new Promise<CuratorSettingsValue>(() => {}) })

    expect(screen.getByText(en.loading)).toBeDefined()
  })

  it('renders the loaded settings, run-hour readout, and owned rows', async () => {
    renderPatrol()

    const master = await screen.findByRole('switch', { name: en.patrolEnabledLabel })
    expect(master.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('05:00')).toBeDefined()
    expect(screen.getByText(translate('patrolEnabledSummary', { time: '05:00' }))).toBeDefined()
    expect((screen.getByRole('slider', { name: en.patrolHourLabel }) as HTMLInputElement).value).toBe('5')
    expect(screen.getByRole('switch', { name: en.patrolAutoReviewLabel }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('switch', { name: en.patrolPromotionLabel }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Prism memory curator')).toBeDefined()
    expect(screen.getByText('Prism wiki curator')).toBeDefined()
    expect(screen.getByText(en.patrolRowsTitle)).toBeDefined()
  })

  it('degrades to one actionable line with retry on a load failure', async () => {
    const readCurator = vi.fn<MemoryPanelFace['readCurator']>()
      .mockRejectedValueOnce(new Error('storage sealed'))
      .mockResolvedValueOnce(settingsValue())
    renderPatrol({ readCurator })

    expect(await screen.findByText(translate('patrolLoadFailed', { reason: 'storage sealed' }))).toBeDefined()
    expect(screen.queryByText(en.patrolRowsTitle)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(await screen.findByRole('heading', { name: en.patrolTitle })).toBeDefined()
    expect(readCurator).toHaveBeenCalledTimes(2)
  })

  it('keeps save disabled until a field changes, then sends only the changed fields', async () => {
    const applyCurator = vi.fn<MemoryPanelFace['applyCurator']>(async (request: CuratorSettingsApplyRequest) => settingsValue({
      hour: request.hour ?? 5,
      wikiAutoReview: request.wikiAutoReview ?? false,
      revision: 4,
    }))
    const { applyCurator: apply } = renderPatrol({ applyCurator })
    await screen.findByRole('heading', { name: en.patrolTitle })
    const save = screen.getByRole('button', { name: en.patrolSave }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(apply).not.toHaveBeenCalled()

    fireEvent.change(screen.getByRole('slider', { name: en.patrolHourLabel }), { target: { value: '7' } })
    expect(screen.getByText('07:00')).toBeDefined()
    expect(screen.getByText(en.patrolDirty)).toBeDefined()
    expect(save.disabled).toBe(false)

    fireEvent.click(screen.getByRole('switch', { name: en.patrolAutoReviewLabel }))
    fireEvent.click(save)

    expect(await screen.findByText(en.patrolSaved)).toBeDefined()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith({ hour: 7, wikiAutoReview: true, expectedRevision: 3 })
    expect(save.disabled).toBe(true)

    fireEvent.change(screen.getByRole('slider', { name: en.patrolHourLabel }), { target: { value: '8' } })
    expect(screen.getByText(en.patrolDirty)).toBeDefined()
    expect(screen.queryByText(en.patrolSaved)).toBeNull()
  })

  it('turns the daily passes off and disables the hour and option controls', async () => {
    const applyCurator = vi.fn<MemoryPanelFace['applyCurator']>(async () => settingsValue({ enabled: false, revision: 4 }))
    const { applyCurator: apply } = renderPatrol({ applyCurator })

    const master = await screen.findByRole('switch', { name: en.patrolEnabledLabel })
    fireEvent.click(master)

    expect(master.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(en.patrolDisabledSummary)).toBeDefined()
    expect((screen.getByRole('slider', { name: en.patrolHourLabel }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('switch', { name: en.patrolAutoReviewLabel }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('switch', { name: en.patrolPromotionLabel }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: en.patrolSave }))
    expect(await screen.findByText(en.patrolSaved)).toBeDefined()
    expect(apply).toHaveBeenCalledWith({ enabled: false, expectedRevision: 3 })
  })

  it('reloads live values and reports the failure on a stale revision', async () => {
    const readCurator = vi.fn<MemoryPanelFace['readCurator']>(async () => settingsValue())
    const applyCurator = vi.fn<MemoryPanelFace['applyCurator']>(async () => {
      throw new CuratorRequestError('prism-core/conflict', 'the settings changed since this page read them; reload and try again')
    })
    renderPatrol({ readCurator, applyCurator })

    await screen.findByRole('heading', { name: en.patrolTitle })
    fireEvent.change(screen.getByRole('slider', { name: en.patrolHourLabel }), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: en.patrolSave }))

    expect(await screen.findByText(translate('patrolApplyFailed', {
      reason: 'the settings changed since this page read them; reload and try again',
    }))).toBeDefined()
    expect(readCurator).toHaveBeenCalledTimes(2)
    expect(screen.getByText('05:00')).toBeDefined()
  })

  it('keeps the draft and reports a plain apply failure without reloading', async () => {
    const readCurator = vi.fn<MemoryPanelFace['readCurator']>(async () => settingsValue())
    const applyCurator = vi.fn<MemoryPanelFace['applyCurator']>(async () => {
      throw new CuratorRequestError('prism-core/settings-failed', 'storage sealed')
    })
    renderPatrol({ readCurator, applyCurator })

    await screen.findByRole('heading', { name: en.patrolTitle })
    fireEvent.change(screen.getByRole('slider', { name: en.patrolHourLabel }), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: en.patrolSave }))

    expect(await screen.findByText(translate('patrolApplyFailed', { reason: 'storage sealed' }))).toBeDefined()
    expect(readCurator).toHaveBeenCalledTimes(1)
    expect(screen.getByText('07:00')).toBeDefined()
  })
})

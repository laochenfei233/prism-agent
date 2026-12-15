/**
 * The memory page: counts over the whole corpus, a keyword search, an operator
 * write, the review inbox, and the record list.
 *
 * Every read and write goes through the injected face, which reaches this
 * plugin's own browser routes; the page holds nothing but the view state it
 * renders, and reloads the overview after each write so the counts and the
 * inbox never disagree with the corpus.
 *
 * @module @prism/prism-memory/client/MemoryPanel
 */

import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import { Button, Input, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives'
import { MEMORY_LAYERS, type MemoryLayer } from '../layers.ts'
import type { MemoryOverview, MemoryRow } from '../web-contract.ts'
import type { MemoryPanelFace } from './api.ts'
import type { Translate } from './locales.ts'
import { PatrolPanel } from './PatrolPanel.tsx'
import { MEMORY_CSS } from './styles.ts'

/** Lifecycle of the page's first read. */
type Phase = 'loading' | 'ready' | 'failed'

/** Which view of the memory page is showing. */
type Tab = 'records' | 'patrol'

/** Everything the page renders, composed by the main slot renderer. */
export type MemoryPanelProps = MemoryPanelFace & {
  /** Translator bound to this plugin's namespace. */
  readonly t: Translate
}

/** Operator-readable text for one thrown value. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The local calendar date of one ISO-8601 stamp. */
function dateOf(iso: string): string {
  return iso.slice(0, 10)
}

/** Render the memory page. */
export function MemoryPanel(props: MemoryPanelProps): ReactNode {
  const { load, search, remember, review, edit, retire, readCurator, applyCurator, t } = props
  const id = useId()
  const [tab, setTab] = useState<Tab>('records')
  const [phase, setPhase] = useState<Phase>('loading')
  const [failure, setFailure] = useState('')
  const [overview, setOverview] = useState<MemoryOverview | null>(null)
  const [matches, setMatches] = useState<readonly MemoryRow[]>([])
  const [searched, setSearched] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [layer, setLayer] = useState<MemoryLayer>('fact')
  const [notice, setNotice] = useState('')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ id: string, text: string } | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setOverview(await load())
      setPhase('ready')
    } catch (error) {
      setFailure(reasonOf(error))
      setPhase('failed')
    }
  }, [load])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /**
   * Run one operation, report its outcome, and reload the corpus.
   * @param operation - the request to perform, answering the notice text.
   */
  const run = async (operation: () => Promise<string>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      setNotice(await operation())
      await refresh()
    } catch (error) {
      setNotice(reasonOf(error))
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const onSearch = (): void => {
    void run(async () => {
      const found = await search(query)
      setMatches(found)
      setSearched(true)
      return found.length === 0 ? t('noMatch') : ''
    })
  }

  const onClear = (): void => {
    setQuery('')
    setMatches([])
    setSearched(false)
    setNotice('')
    setFailed(false)
    setEditing(null)
  }

  const onAdd = (): void => {
    const text = draft.trim()
    if (text === '') return
    void run(async () => {
      const stored = await remember(text, layer)
      setDraft('')
      return t(stored.outcome === 'existing' ? 'existing' : 'stored', { id: stored.row.id })
    })
  }

  const onReview = (row: MemoryRow, decision: 'approve' | 'reject'): void => {
    void run(async () => {
      const settled = await review(row.id, decision)
      return t(decision === 'approve' ? 'approved' : 'rejected', { id: settled.id })
    })
  }

  const onEditSave = (): void => {
    if (editing === null || editing.text.trim() === '') return
    const target = editing
    void run(async () => {
      const rewritten = await edit(target.id, target.text.trim())
      setEditing(null)
      return t('edited', { id: rewritten.id })
    })
  }

  const onRetire = (row: MemoryRow): void => {
    void run(async () => {
      const retired = await retire(row.id)
      return t('retired', { id: retired.id })
    })
  }

  const counts = overview?.counts
  const shown = searched ? matches : overview?.recent ?? []
  const heading = searched ? t('searchHeading') : t('recentHeading')
  const recordsTabId = `${id}-records`
  const patrolTabId = `${id}-patrol`
  const recordsPanelId = `${id}-records-panel`
  const patrolPanelId = `${id}-patrol-panel`
  const tabs = [
    { value: 'records' as const, label: t('tabRecords'), id: recordsTabId, panelId: recordsPanelId },
    { value: 'patrol' as const, label: t('tabPatrol'), id: patrolTabId, panelId: patrolPanelId },
  ] as const

  return (
    <div className="pm-page">
      <style>{MEMORY_CSS}</style>
      <header className="pm-head">
        <div className="pm-headrow">
          <h1>{t('title')}</h1>
          <p className="pm-counts">
            {t('counts', {
              total: counts?.total ?? 0,
              pending: counts?.byStatus.pending ?? 0,
              layers: Object.keys(counts?.byLayer ?? {}).length,
            })}
          </p>
        </div>
        <SegmentedTabs
          className="pm-tabs"
          value={tab}
          onChange={setTab}
          label={t('tabListLabel')}
          items={tabs}
        />
      </header>

      {tab === 'records' && (
        <div
          className="pm-panel pm-panel-records"
          id={recordsPanelId}
          role="tabpanel"
          aria-labelledby={recordsTabId}
        >
          <form
            className="pm-bar"
            onSubmit={(event) => {
              event.preventDefault()
              onSearch()
            }}
          >
            <Input
              className="pm-grow"
              value={query}
              placeholder={t('searchHint')}
              aria-label={t('searchHint')}
              onChange={event => { setQuery(event.currentTarget.value) }}
            />
            <Button type="submit" disabled={busy}>{t('searchAction')}</Button>
            <Button type="button" variant="ghost" disabled={busy || (!searched && query === '')} onClick={onClear}>
              {t('searchClear')}
            </Button>
          </form>

          <form
            className="pm-bar"
            onSubmit={(event) => {
              event.preventDefault()
              onAdd()
            }}
          >
            <Input
              className="pm-grow"
              value={draft}
              placeholder={t('addHint')}
              aria-label={t('addHint')}
              onChange={event => { setDraft(event.currentTarget.value) }}
            />
            <select
              className="pm-layer"
              value={layer}
              aria-label={t('layerLabel')}
              onChange={(event) => { setLayer(event.currentTarget.value as MemoryLayer) }}
            >
              {MEMORY_LAYERS.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
            <Button type="submit" variant="primary" disabled={busy || draft.trim() === ''}>{t('addAction')}</Button>
          </form>

          <p className="pm-notice" data-tone={failed ? 'error' : undefined}>{notice}</p>

          {phase === 'loading' && <p className="pm-state">{t('loading')}</p>}
          {phase === 'failed' && (
            <p className="pm-state">
              {t('failed', { reason: failure })}
              {' '}
              <Button size="sm" onClick={() => { void refresh() }}>{t('retry')}</Button>
            </p>
          )}

          {phase === 'ready' && (
            <div className="pm-body">
              {(overview?.pending.length ?? 0) > 0 && (
                <section className="pm-section">
                  <h2>{t('reviewHeading')}</h2>
                  <ul className="pm-list">
                    {(overview?.pending ?? []).map(row => (
                      <li key={row.id} className="pm-row">
                        <div className="pm-row-meta">
                          <span className="pm-badge" data-layer={row.layer}>{row.layer}</span>
                          <span>{row.kind}</span>
                          <span>{row.scope}</span>
                          <span>{dateOf(row.createdAt)}</span>
                        </div>
                        <p className="pm-row-text">{row.text}</p>
                        <div className="pm-actions">
                          <Button size="sm" variant="primary" disabled={busy} onClick={() => { onReview(row, 'approve') }}>
                            {t('reviewApprove')}
                          </Button>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => { onReview(row, 'reject') }}>
                            {t('reviewReject')}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="pm-section">
                <h2>{heading}</h2>
                {shown.length === 0
                  ? <p className="pm-state">{searched ? t('noMatch') : t('empty')}</p>
                  : (
                    <ul className="pm-list">
                      {shown.map(row => (
                        <li key={row.id} className="pm-row">
                          <div className="pm-row-meta">
                            <span className="pm-badge" data-layer={row.layer}>{row.layer}</span>
                            <span>{row.kind}</span>
                            <span title={t('scopeLabel')}>{row.scope}</span>
                            <span>{dateOf(row.createdAt)}</span>
                            <span>{row.id}</span>
                          </div>
                          {editing?.id === row.id ? (
                            <div className="pm-bar">
                              <Input
                                className="pm-grow"
                                value={editing.text}
                                placeholder={t('editHint')}
                                aria-label={t('editHint')}
                                autoFocus
                                onChange={event => { setEditing({ id: row.id, text: event.currentTarget.value }) }}
                              />
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                disabled={busy || editing.text.trim() === ''}
                                onClick={onEditSave}
                              >
                                {t('editSave')}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => { setEditing(null) }}
                              >
                                {t('editCancel')}
                              </Button>
                            </div>
                          ) : (
                            <>
                              <p className="pm-row-text">{row.text}</p>
                              {/* Edit and retire are operator writes with no calling
                                  session, so only a global record is reachable; the
                                  host refuses the rest, and the buttons say so up
                                  front by not rendering. */}
                              {row.scope === 'global' && (
                                <div className="pm-actions">
                                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { setEditing({ id: row.id, text: row.text }) }}>
                                    {t('editAction')}
                                  </Button>
                                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => { onRetire(row) }}>
                                    {t('retireAction')}
                                  </Button>
                                </div>
                              )}
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
            </div>
          )}
        </div>
      )}

      {tab === 'patrol' && (
        <div
          className="pm-panel pm-panel-patrol"
          id={patrolPanelId}
          role="tabpanel"
          aria-labelledby={patrolTabId}
        >
          <PatrolPanel readCurator={readCurator} applyCurator={applyCurator} t={t} />
        </div>
      )}
    </div>
  )
}

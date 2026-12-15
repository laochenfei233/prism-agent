/**
 * Sources & Review sub-panel: user-gated review candidate queue (approve to
 * launch an independent Review-Compiler Agent, or dismiss) and the `raw/`
 * source manager (list, inspect, upload/add, and dispatch for compilation).
 * @module @prism/prism-wiki/src/client/WikiSourcesPanel
 */

import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  Button, Input, PathLabel, StateDot, Tag, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WikiCandidateSourceKind, WikiCandidateStatus } from '../types.ts'
import type {
  WikiCandidateAddRequest, WikiCandidateDismissRequest, WikiCandidateMutationValue,
  WikiCandidatePayload, WikiCandidatesValue, WikiReviewDispatchApiRequest,
  WikiReviewDispatchApiValue, WikiSourceAddRequest, WikiSourceAddValue, WikiSourceRequest,
  WikiSourceSummaryPayload, WikiSourceValue, WikiSourcesValue,
} from '../web-contract.ts'
import type { WikiTranslate } from './WikiRoutesPanel.tsx'
import type { WikiLocaleKey } from './locales.ts'
import css from './WikiPage.module.css'

/** Minimal host face the Sources & Review sub-panel requires. */
export interface WikiSourcesFace {
  readonly sources: (signal?: AbortSignal) => Promise<WikiSourcesValue>
  readonly source: (request: WikiSourceRequest, signal?: AbortSignal) => Promise<WikiSourceValue>
  readonly sourceAdd: (request: WikiSourceAddRequest, signal?: AbortSignal) => Promise<WikiSourceAddValue>
  readonly candidates: (signal?: AbortSignal) => Promise<WikiCandidatesValue>
  readonly candidateAdd: (request: WikiCandidateAddRequest, signal?: AbortSignal) => Promise<WikiCandidateMutationValue>
  readonly candidateDismiss: (request: WikiCandidateDismissRequest, signal?: AbortSignal) => Promise<WikiCandidateMutationValue>
  readonly reviewDispatch: (request: WikiReviewDispatchApiRequest, signal?: AbortSignal) => Promise<WikiReviewDispatchApiValue>
  readonly notify: (text: string, tone: 'success' | 'warning') => void
}

/** Props of {@link WikiSourcesPanel}. */
export interface WikiSourcesPanelProps {
  readonly t: WikiTranslate
  readonly face: WikiSourcesFace
  readonly onOpenPage: (path: string) => void
  readonly onFailure: (message: string) => void
}

const CANDIDATE_STATUS_KEYS: Record<WikiCandidateStatus, WikiLocaleKey> = {
  pending: 'candidateStatusPending',
  dispatched: 'candidateStatusDispatched',
  rejected: 'candidateStatusRejected',
}

const CANDIDATE_ORIGIN_KEYS: Record<WikiCandidateSourceKind, WikiLocaleKey> = {
  turn: 'candidateOriginTurn',
  'raw-source': 'candidateOriginRaw',
  manual: 'candidateOriginManual',
  flag: 'candidateOriginFlag',
  memory: 'candidateOriginMemory',
}

function candidateTone(status: WikiCandidateStatus): TagTone {
  if (status === 'pending') return 'warning'
  if (status === 'dispatched') return 'success'
  return 'quiet'
}

/** Extract readable text from an error value. */
function errorMessage(error: unknown): string {
  /* v8 ignore next -- host/fetch failures are Error instances. */
  return error instanceof Error ? error.message : String(error)
}

/** Render the user-gated Review Candidates queue and `raw/` Sources manager. */
export function WikiSourcesPanel({ t, face, onOpenPage, onFailure }: WikiSourcesPanelProps): ReactNode {
  const [candidates, setCandidates] = useState<readonly WikiCandidatePayload[]>([])
  const [sources, setSources] = useState<readonly WikiSourceSummaryPayload[]>([])
  const [showCandidateForm, setShowCandidateForm] = useState(false)
  const [candTitle, setCandTitle] = useState('')
  const [candSummary, setCandSummary] = useState('')
  const [showSourceForm, setShowSourceForm] = useState(false)
  const [sourcePath, setSourcePath] = useState('')
  const [sourceText, setSourceText] = useState('')
  const [preview, setPreview] = useState<WikiSourceValue | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const refreshAll = useCallback(async () => {
    try {
      const [candResp, srcResp] = await Promise.all([face.candidates(), face.sources()])
      setCandidates(candResp.candidates)
      setSources(srcResp.sources)
    } catch (error: unknown) {
      onFailure(t('loadFailed', { reason: errorMessage(error) }))
    }
  }, [face, onFailure, t])

  useEffect(() => { void refreshAll() }, [refreshAll])

  const submitCandidate = useCallback(async (): Promise<void> => {
    setBusyId('candidate-add')
    try {
      await face.candidateAdd({ title: candTitle.trim(), summary: candSummary.trim() })
      setCandTitle('')
      setCandSummary('')
      setShowCandidateForm(false)
      face.notify(t('candidateAdded'), 'success')
      await refreshAll()
    } catch (error: unknown) {
      onFailure(t('saveFailed', { reason: errorMessage(error) }))
    } finally {
      setBusyId(null)
    }
  }, [candSummary, candTitle, face, onFailure, refreshAll, t])

  const approveCandidate = useCallback(async (candidateId: string): Promise<void> => {
    setBusyId(candidateId)
    try {
      const receipt = await face.reviewDispatch({ kind: 'candidate', candidateId })
      face.notify(t('reviewDispatched', { sessionId: receipt.sessionId }), 'success')
      await refreshAll()
    } catch (error: unknown) {
      onFailure(t('reviewFailed', { reason: errorMessage(error) }))
    } finally {
      setBusyId(null)
    }
  }, [face, onFailure, refreshAll, t])

  const dismissCandidate = useCallback(async (id: string): Promise<void> => {
    setBusyId(id)
    try {
      await face.candidateDismiss({ id })
      face.notify(t('candidateDismissed'), 'success')
      await refreshAll()
    } catch (error: unknown) {
      onFailure(t('saveFailed', { reason: errorMessage(error) }))
    } finally {
      setBusyId(null)
    }
  }, [face, onFailure, refreshAll, t])

  const submitSource = useCallback(async (): Promise<void> => {
    setBusyId('source-add')
    try {
      const added = await face.sourceAdd({ path: sourcePath.trim(), text: sourceText })
      setSourcePath('')
      setSourceText('')
      setShowSourceForm(false)
      face.notify(t('rawSourceAdded', { path: added.source.path }), 'success')
      await refreshAll()
    } catch (error: unknown) {
      onFailure(t('saveFailed', { reason: errorMessage(error) }))
    } finally {
      setBusyId(null)
    }
  }, [face, onFailure, refreshAll, sourcePath, sourceText, t])

  const reviewSource = useCallback(async (path: string): Promise<void> => {
    setBusyId(`src:${path}`)
    try {
      const receipt = await face.reviewDispatch({ kind: 'source', path })
      face.notify(t('reviewDispatched', { sessionId: receipt.sessionId }), 'success')
    } catch (error: unknown) {
      onFailure(t('reviewFailed', { reason: errorMessage(error) }))
    } finally {
      setBusyId(null)
    }
  }, [face, onFailure, t])

  const inspectSource = useCallback(async (path: string): Promise<void> => {
    setBusyId(`read:${path}`)
    try {
      setPreview(await face.source({ path }))
    } catch (error: unknown) {
      onFailure(t('sourceFailed', { reason: errorMessage(error) }))
    } finally {
      setBusyId(null)
    }
  }, [face, onFailure, t])

  const toggleCandidateForm = useCallback((): void => { setShowCandidateForm(open => !open) }, [])
  const changeCandidateTitle = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setCandTitle(event.target.value)
  }, [])
  const submitCandidateClick = useCallback((): void => { void submitCandidate() }, [submitCandidate])
  const cancelCandidateForm = useCallback((): void => { setShowCandidateForm(false) }, [])
  const approveCandidateClick = useCallback((candidateId: string): (() => void) => {
    return (): void => { void approveCandidate(candidateId) }
  }, [approveCandidate])
  const dismissCandidateClick = useCallback((id: string): (() => void) => {
    return (): void => { void dismissCandidate(id) }
  }, [dismissCandidate])
  const toggleSourceForm = useCallback((): void => { setShowSourceForm(open => !open) }, [])
  const changeSourcePath = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setSourcePath(event.target.value)
  }, [])
  const submitSourceClick = useCallback((): void => { void submitSource() }, [submitSource])
  const cancelSourceForm = useCallback((): void => { setShowSourceForm(false) }, [])
  const inspectSourceClick = useCallback((path: string): (() => void) => {
    return (): void => { void inspectSource(path) }
  }, [inspectSource])
  const reviewSourceClick = useCallback((path: string): (() => void) => {
    return (): void => { void reviewSource(path) }
  }, [reviewSource])

  return (
    <div className={css.columns}>
      <section className={css.workbenchCard}>
        <div className={css.healthHead}>
          <h2 className={css.sectionTitle}>{t('candidatesTitle')}</h2>
          <Button variant="outline" onClick={toggleCandidateForm}>
            {t('candidateNewToggle')}
          </Button>
        </div>
        <p className={css.hint}>{t('candidatesIntro')}</p>

        {showCandidateForm && (
          <div className={css.editor}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('candidateTitleLabel')}</span>
              <Input
                value={candTitle}
                placeholder={t('candidateTitlePlaceholder')}
                onChange={changeCandidateTitle}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('candidateSummaryLabel')}</span>
              <textarea
                className={css.textarea}
                aria-label={t('candidateSummaryLabel')}
                placeholder={t('candidateSummaryPlaceholder')}
                value={candSummary}
                onChange={(event) => { setCandSummary(event.target.value) }}
              />
            </label>
            <div className={css.actions}>
              <Button variant="primary" disabled={busyId !== null} onClick={submitCandidateClick}>
                {t('candidateSubmit')}
              </Button>
              <Button variant="ghost" onClick={cancelCandidateForm}>{t('cancel')}</Button>
            </div>
          </div>
        )}

        {candidates.length === 0 ? (
          <p className={css.placeholder}>{t('candidatesEmpty')}</p>
        ) : (
          <ul className={css.hits}>
            {candidates.map(candidate => (
              <li key={candidate.id} className={css.ruleCard}>
                <div className={css.ruleHead}>
                  <span className={css.rowTitle}>{candidate.title}</span>
                  <Tag tone={candidateTone(candidate.status)}>{t(CANDIDATE_STATUS_KEYS[candidate.status])}</Tag>
                  <Tag tone="outline">{t(CANDIDATE_ORIGIN_KEYS[candidate.sourceKind])}</Tag>
                </div>
                <p className={css.hitExcerpt}>{candidate.summary}</p>
                {candidate.reviewSessionId !== null && (
                  <p className={css.hint}>{t('candidateSession', { sessionId: candidate.reviewSessionId })}</p>
                )}
                {candidate.status === 'pending' && (
                  <div className={css.actions}>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busyId !== null}
                      onClick={approveCandidateClick(candidate.id)}
                    >
                      {t('candidateApprove')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId !== null}
                      onClick={dismissCandidateClick(candidate.id)}
                    >
                      {t('candidateDismiss')}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={css.section}>
        <div className={css.healthHead}>
          <h3 className={css.sectionTitle}>{t('rawSourcesTitle')}</h3>
          <Button variant="outline" onClick={toggleSourceForm}>
            {t('rawSourceAddToggle')}
          </Button>
        </div>

        {showSourceForm && (
          <div className={css.editor}>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('rawSourcePathLabel')}</span>
                <Input
                  value={sourcePath}
                  placeholder={t('rawSourcePathPlaceholder')}
                  onChange={changeSourcePath}
                />
              </label>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('rawSourceFileLabel')}</span>
                <input
                  type="file"
                  accept=".md,.txt,.json,.yaml,.yml,.csv"
                  aria-label={t('rawSourceFileLabel')}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file === undefined) return
                    void file.text().then((loaded) => {
                      setSourceText(loaded)
                      if (sourcePath.trim() === '') setSourcePath(`imports/${file.name}`)
                    }, (error: unknown) => {
                      onFailure(t('sourceFailed', { reason: errorMessage(error) }))
                    })
                  }}
                />
              </label>
            </div>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('rawSourceTextLabel')}</span>
              <textarea
                className={css.textarea}
                aria-label={t('rawSourceTextLabel')}
                placeholder={t('rawSourceTextPlaceholder')}
                value={sourceText}
                onChange={(event) => { setSourceText(event.target.value) }}
              />
            </label>
            <div className={css.actions}>
              <Button variant="primary" disabled={busyId !== null} onClick={submitSourceClick}>
                {t('rawSourceSubmit')}
              </Button>
              <Button variant="ghost" onClick={cancelSourceForm}>{t('cancel')}</Button>
            </div>
          </div>
        )}

        {sources.length === 0 ? (
          <p className={css.placeholder}>{t('rawSourcesEmpty')}</p>
        ) : (
          <ul className={css.hits}>
            {sources.map(src => (
              <li key={src.path} className={css.ruleCard}>
                <div className={css.ruleHead}>
                  <StateDot state={src.integrated ? 'done' : 'warning'} />
                  <PathLabel path={`raw/${src.path}`} className={css.sourcePath} />
                  <Tag tone={src.integrated ? 'success' : 'warning'}>
                    {src.integrated ? t('rawSourceIntegrated') : t('rawSourcePending')}
                  </Tag>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyId !== null}
                    onClick={inspectSourceClick(src.path)}
                  >
                    {t('rawSourcePreview')}
                  </Button>
                  {!src.integrated && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId !== null}
                      onClick={reviewSourceClick(src.path)}
                    >
                      {t('rawSourceReview')}
                    </Button>
                  )}
                </div>
                {src.pages.length > 0 && (
                  <ul className={css.chips}>
                    {src.pages.map(pagePath => (
                      <li key={pagePath}>
                        <button type="button" className={css.chip} onClick={() => { onOpenPage(pagePath) }}>
                          {pagePath}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}

        {preview !== null && (
          <div className={css.sourcePanel}>
            <div className={css.sourceHead}>
              <PathLabel path={`raw/${preview.path}`} className={css.sourcePath} />
              {preview.truncated && <span className={css.hint}>{t('sourceTruncated')}</span>}
              <button type="button" className={css.dismiss} onClick={() => { setPreview(null) }}>
                {t('dismiss')}
              </button>
            </div>
            <pre className={css.sourceText}>{preview.text}</pre>
          </div>
        )}
      </section>
    </div>
  )
}

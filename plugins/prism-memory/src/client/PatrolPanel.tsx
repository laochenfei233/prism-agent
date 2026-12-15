/**
 * The daily patrol panel inside the memory page: the master switch, the run
 * hour, the pass switches, the owned row states, and save feedback.
 *
 * The panel reads and writes the curator settings through the injected face,
 * which reaches the `@prism/prism-core` routes; a load failure renders one
 * actionable line with a retry instead of dead controls.
 * @module @prism/prism-memory/client/PatrolPanel
 */

import { useCallback, useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CuratorSettingsApplyRequest, CuratorSettingsValue } from '@prism/prism-core'
import type { MemoryPanelFace } from './api.ts'
import { CuratorRequestError } from './curator-api.ts'
import type { Translate } from './locales.ts'

/** Props the memory page hands the patrol panel. */
export type PatrolPanelProps = Pick<MemoryPanelFace, 'readCurator' | 'applyCurator'> & {
  /** Translator bound to this plugin's namespace. */
  readonly t: Translate
}

/** The editable draft the controls bind to. */
interface Draft {
  /** Whether the daily passes run at all. */
  readonly enabled: boolean
  /** The run hour, 0–23. */
  readonly hour: number
  /** Whether a finding-bearing wiki pass dispatches one lint review. */
  readonly wikiAutoReview: boolean
  /** Whether promoted memory claims are filed as wiki review candidates. */
  readonly wikiPromotion: boolean
}

/** The draft read from one loaded settings value. */
function draftOf(value: CuratorSettingsValue): Draft {
  return {
    enabled: value.enabled,
    hour: value.hour,
    wikiAutoReview: value.wikiAutoReview,
    wikiPromotion: value.wikiPromotion,
  }
}

/** Two-digit `HH:00` rendering of one run hour. */
function timeOf(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/** The hour marks printed under the run-hour range. */
const SCALE_HOURS = [0, 6, 12, 18, 23] as const

/** Inline style carrying the run-hour progress fraction to the range track. */
type RangeStyle = CSSProperties & Record<'--pm-patrol-progress', string>

/** One line of operator feedback beside the save button. */
interface Notice {
  /** Copy key. */
  readonly key: 'patrolSaved' | 'patrolApplyFailed'
  /** Whether the notice reads as a success. */
  readonly saved: boolean
  /** The reason parameter, when the copy carries one. */
  readonly reason?: string
}

/** Render the daily patrol panel. */
export function PatrolPanel({ readCurator, applyCurator, t }: PatrolPanelProps): ReactNode {
  const id = useId()
  const [value, setValue] = useState<CuratorSettingsValue | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loadFailure, setLoadFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async (signal?: AbortSignal): Promise<void> => {
    setLoadFailure(null)
    try {
      const fresh = await readCurator(signal)
      if (signal?.aborted === true) return
      setValue(fresh)
      setDraft(draftOf(fresh))
    } catch (cause) {
      if (signal?.aborted === true) return
      setLoadFailure(cause instanceof Error ? cause.message : String(cause))
    }
  }, [readCurator])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => {
      controller.abort()
    }
  }, [load])

  if (loadFailure !== null) {
    return (
      <div className="pm-patrol">
        <div className="pm-card pm-patrol-failure">
          <p className="pm-state">{t('patrolLoadFailed', { reason: loadFailure })}</p>
          <Button size="sm" onClick={() => { void load() }}>{t('retry')}</Button>
        </div>
      </div>
    )
  }
  if (value === null || draft === null) {
    return (
      <div className="pm-patrol">
        <p className="pm-state">{t('loading')}</p>
      </div>
    )
  }

  const dirty = draft.enabled !== value.enabled
    || draft.hour !== value.hour
    || draft.wikiAutoReview !== value.wikiAutoReview
    || draft.wikiPromotion !== value.wikiPromotion
  const locked = saving || !draft.enabled
  const time = timeOf(draft.hour)
  const rangeStyle: RangeStyle = { '--pm-patrol-progress': `${(draft.hour / 23) * 100}%` }
  const autoReviewHintId = `${id}-auto-review-hint`
  const promotionHintId = `${id}-promotion-hint`

  /** Apply one control edit and clear stale feedback. */
  const edit = (patch: Partial<Draft>): void => {
    setDraft({ ...draft, ...patch })
    setNotice(null)
  }

  /** Apply the draft through the Host route and refresh the view. */
  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setNotice(null)
    const request: CuratorSettingsApplyRequest = {
      ...(draft.enabled === value.enabled ? {} : { enabled: draft.enabled }),
      ...(draft.hour === value.hour ? {} : { hour: draft.hour }),
      ...(draft.wikiAutoReview === value.wikiAutoReview ? {} : { wikiAutoReview: draft.wikiAutoReview }),
      ...(draft.wikiPromotion === value.wikiPromotion ? {} : { wikiPromotion: draft.wikiPromotion }),
      expectedRevision: value.revision,
    }
    try {
      const fresh = await applyCurator(request)
      setValue(fresh)
      setDraft(draftOf(fresh))
      setNotice({ key: 'patrolSaved', saved: true })
    } catch (cause) {
      const code = cause instanceof CuratorRequestError ? cause.code : ''
      if (code === 'prism-core/conflict') {
        // The namespace moved under the form: reload so the operator edits the
        // current values instead of layering another stale write.
        await load()
      }
      setNotice({
        key: 'patrolApplyFailed',
        saved: false,
        reason: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setSaving(false)
    }
  }

  let noticeText: string | null = null
  if (notice !== null) {
    noticeText = notice.key === 'patrolApplyFailed'
      ? t(notice.key, { reason: notice.reason ?? '' })
      : t(notice.key)
  }
  let statusLine: ReactNode = null
  if (notice !== null) {
    statusLine = (
      <p className="pm-patrol-notice" role="status" data-tone={notice.saved ? 'saved' : 'error'}>
        {noticeText}
      </p>
    )
  } else if (dirty) {
    statusLine = <p className="pm-patrol-notice" role="status">{t('patrolDirty')}</p>
  }

  return (
    <div className="pm-patrol">
      <div className="pm-card pm-patrol-master">
        <div className="pm-patrol-mastertext">
          <h2 className="pm-patrol-title">{t('patrolTitle')}</h2>
          <p className="pm-patrol-summary">
            {draft.enabled ? t('patrolEnabledSummary', { time }) : t('patrolDisabledSummary')}
          </p>
        </div>
        <Switch
          checked={draft.enabled}
          onChange={(next) => { edit({ enabled: next }) }}
          label={t('patrolEnabledLabel')}
          disabled={saving}
        />
      </div>

      <div className="pm-card pm-patrol-clock" data-enabled={draft.enabled}>
        <div className="pm-patrol-cardhead">
          <span className="pm-eyebrow">{t('patrolHourLabel')}</span>
          <span className="pm-patrol-local">{t('patrolLocalTime')}</span>
        </div>
        <p className="pm-patrol-time">{time}</p>
        <input
          className="pm-patrol-range"
          type="range"
          min={0}
          max={23}
          step={1}
          value={draft.hour}
          disabled={locked}
          aria-label={t('patrolHourLabel')}
          aria-valuetext={time}
          style={rangeStyle}
          onChange={(event) => { edit({ hour: Number(event.currentTarget.value) }) }}
        />
        <div className="pm-patrol-scale" aria-hidden="true">
          {SCALE_HOURS.map(hour => <span key={hour}>{String(hour).padStart(2, '0')}</span>)}
        </div>
      </div>

      <div className="pm-card pm-patrol-options" data-enabled={draft.enabled}>
        <div className="pm-patrol-row">
          <div className="pm-patrol-rowtext">
            <span className="pm-patrol-label">{t('patrolAutoReviewLabel')}</span>
            <p className="pm-hint" id={autoReviewHintId}>{t('patrolAutoReviewHint')}</p>
          </div>
          <Switch
            checked={draft.wikiAutoReview}
            onChange={(next) => { edit({ wikiAutoReview: next }) }}
            label={t('patrolAutoReviewLabel')}
            describedBy={autoReviewHintId}
            disabled={locked}
          />
        </div>
        <div className="pm-patrol-row">
          <div className="pm-patrol-rowtext">
            <span className="pm-patrol-label">{t('patrolPromotionLabel')}</span>
            <p className="pm-hint" id={promotionHintId}>{t('patrolPromotionHint')}</p>
          </div>
          <Switch
            checked={draft.wikiPromotion}
            onChange={(next) => { edit({ wikiPromotion: next }) }}
            label={t('patrolPromotionLabel')}
            describedBy={promotionHintId}
            disabled={locked}
          />
        </div>
      </div>

      <div className="pm-card pm-patrol-ownedcard">
        <span className="pm-eyebrow">{t('patrolRowsTitle')}</span>
        <ul className="pm-patrol-ownedlist">
          {value.rows.map(row => (
            <li key={row.title} className="pm-patrol-owned">
              <span className="pm-patrol-dot" data-active={row.state === 'active'} aria-hidden="true" />
              <span className="pm-patrol-ownedtitle">{row.title}</span>
              <span className="pm-patrol-state" data-active={row.state === 'active'}>{row.state}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="pm-patrol-actions">
        <Button
          variant="primary"
          disabled={saving || !dirty}
          onClick={() => { void save() }}
        >
          {saving ? t('patrolSaving') : t('patrolSave')}
        </Button>
        {statusLine}
      </div>
    </div>
  )
}

/**
 * Settings · Curator section: whether the daily knowledge passes run, the hour
 * they run at, the switches the passes act on, and the owned schedule rows'
 * states.
 *
 * The section reads and writes through the prism-core Host routes; a load
 * failure renders one actionable line instead of dead controls.
 */
import { useCallback, useEffect, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CuratorRequestError, createCuratorApi, type CuratorApi } from './api.ts'
import type { CuratorLocaleKey } from './locales.ts'
import { NS } from './locales.ts'
import { CURATOR_CSS } from './styles.ts'

/** Props bound by the settings renderer: the section runtime and this namespace's translator. */
export type CuratorSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<typeof NS>

/** The section's client; stateless, so one instance serves every mount. */
const api: CuratorApi = createCuratorApi()

/** The editable draft the form controls bind to. */
interface Draft {
  /** The enabled switch. */
  readonly enabled: boolean
  /** The hour field's text. */
  readonly hour: string
  /** The auto-review switch. */
  readonly wikiAutoReview: boolean
  /** The promotion switch. */
  readonly wikiPromotion: boolean
}

/** The draft read from one loaded settings value. */
function draftOf(value: {
  enabled: boolean
  hour: number
  wikiAutoReview: boolean
  wikiPromotion: boolean
}): Draft {
  return {
    enabled: value.enabled,
    hour: String(value.hour),
    wikiAutoReview: value.wikiAutoReview,
    wikiPromotion: value.wikiPromotion,
  }
}

/** One line of operator feedback under the form. */
interface Notice {
  /** Copy key. */
  readonly key: CuratorLocaleKey
  /** Whether the notice reads as a success. */
  readonly saved: boolean
  /** The reason parameter, when the copy carries one. */
  readonly reason?: string
}

/**
 * Render the Curator section.
 * @param props - the bound translator; the close callback is part of the
 *   section seat's props but this page never needs it.
 * @returns the section.
 */
export function CuratorSection({ t }: CuratorSectionProps) {
  const [value, setValue] = useState<{
    readonly enabled: boolean
    readonly hour: number
    readonly wikiAutoReview: boolean
    readonly wikiPromotion: boolean
    readonly revision: number
    readonly rows: readonly { readonly title: string; readonly state: string }[]
  } | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loadFailure, setLoadFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const fresh = await api.read(signal)
      setValue(fresh)
      setDraft(draftOf(fresh))
      setLoadFailure(null)
    } catch (cause) {
      /* v8 ignore next -- read failures are CuratorRequestErrors; the string arm is a defensive fallback */
      setLoadFailure(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => {
      controller.abort()
    }
  }, [load])

  if (loadFailure !== null) {
    return (
      <div className="pa-curator">
        <style>{CURATOR_CSS}</style>
        <p>{t('loadFailed', { reason: loadFailure })}</p>
      </div>
    )
  }
  if (value === null || draft === null) return <div className="pa-curator"><style>{CURATOR_CSS}</style></div>

  const dirty = draft.enabled !== value.enabled || draft.hour !== String(value.hour)
  const dirtySwitches = draft.wikiAutoReview !== value.wikiAutoReview || draft.wikiPromotion !== value.wikiPromotion

  /** Apply the draft through the Host route and refresh the view. */
  const save = async (): Promise<void> => {
    /* v8 ignore next -- the save button disables while saving; the guard is defensive */
    if (saving) return
    setSaving(true)
    setNotice(null)
    const hour = Number(draft.hour)
    try {
      const fresh = await api.apply({
        ...(draft.enabled === value.enabled ? {} : { enabled: draft.enabled }),
        ...(value.hour === hour ? {} : { hour }),
        ...(draft.wikiAutoReview === value.wikiAutoReview ? {} : { wikiAutoReview: draft.wikiAutoReview }),
        ...(draft.wikiPromotion === value.wikiPromotion ? {} : { wikiPromotion: draft.wikiPromotion }),
        expectedRevision: value.revision,
      })
      setValue(fresh)
      setDraft(draftOf(fresh))
      setNotice({ key: 'saved', saved: true })
    } catch (cause) {
      /* v8 ignore next -- apply failures are CuratorRequestErrors; the bare-string arm is a defensive fallback */
      const code = cause instanceof CuratorRequestError ? cause.code : ''
      if (code === 'prism-core/conflict') {
        // The namespace moved under the form: reload so the operator edits the
        // current values instead of layering another stale write.
        await load()
      }
      /* v8 ignore next -- apply failures are Errors; the string arm is a defensive fallback */
      setNotice({ key: 'applyFailed', saved: false, reason: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      setSaving(false)
    }
  }

  /** The one feedback line under the form, when a notice stands. */
  let noticeText: string | null = null
  if (notice !== null) {
    /* v8 ignore next -- both arms render through the saved and failed cases; v8 mis-remaps this JSX-adjacent ternary */
    noticeText = notice.key === 'applyFailed' ? t(notice.key, { reason: notice.reason ?? '' }) : t(notice.key)
  }
  return (
    <div className="pa-curator">
      <style>{CURATOR_CSS}</style>
      <p>{t('intro')}</p>
      <label className="pa-switch">
        <input
          type="checkbox" checked={draft.enabled}
          onChange={(event) => {
            setDraft({ ...draft, enabled: event.target.checked })
          }}
        />
        <span>
          {t('enabledLabel')}
          <br />
          <span className="pa-hint">{t('enabledHint')}</span>
        </span>
      </label>
      <label>
        <span>{t('hourLabel')}</span>
        <input
          type="number" min={0} max={23} value={draft.hour}
          onChange={(event) => {
            setDraft({ ...draft, hour: event.target.value })
          }}
        />
      </label>
      <label className="pa-switch">
        <input
          type="checkbox" checked={draft.wikiAutoReview}
          onChange={(event) => {
            setDraft({ ...draft, wikiAutoReview: event.target.checked })
          }}
        />
        <span>
          {t('autoReviewLabel')}
          <br />
          <span className="pa-hint">{t('autoReviewHint')}</span>
        </span>
      </label>
      <label className="pa-switch">
        <input
          type="checkbox" checked={draft.wikiPromotion}
          onChange={(event) => {
            setDraft({ ...draft, wikiPromotion: event.target.checked })
          }}
        />
        <span>
          {t('promotionLabel')}
          <br />
          <span className="pa-hint">{t('promotionHint')}</span>
        </span>
      </label>
      <div>
        <p>{t('rowsTitle')}</p>
        <ul>
          {value.rows.map(row => (
            <li key={row.title}><span>{row.title}</span><span>{row.state}</span></li>
          ))}
        </ul>
      </div>
      <button
        type="button" data-variant="primary"
        disabled={saving || !(dirty || dirtySwitches)}
        onClick={() => { void save() }}
      >
        {saving ? t('saving') : t('save')}
      </button>
      {notice === null
        ? (dirty || dirtySwitches ? <p>{t('dirty')}</p> : null)
        : <p className="pa-notice" data-tone={notice.saved ? 'saved' : 'error'}>
          {noticeText}
        </p>}
    </div>
  )
}

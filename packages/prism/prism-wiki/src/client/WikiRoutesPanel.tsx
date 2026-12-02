/**
 * Knowledge Routing Workbench sub-panel: live multi-signal route tester with
 * `<prism-wiki-context>` injection preview, plus the declarative `routes.yml`
 * rule editor with optimistic revision persistence.
 * @module @prism/prism-wiki/src/client/WikiRoutesPanel
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Button, FileTypeIcon, Input, PathLabel, Pill, StateDot, Tag, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { WikiRouteMode, WikiRouteReasonKind } from '../types.ts'
import type {
  WikiRouteApiRequest, WikiRouteApiValue, WikiRouteRulePayload, WikiRoutesSaveRequest, WikiRoutesValue,
} from '../web-contract.ts'
import type { WikiLocaleKey } from './locales.ts'
import css from './WikiPage.module.css'

/** Localized string resolver for the `wikiVault` dictionary. */
export type WikiTranslate = (key: WikiLocaleKey, vars?: Readonly<Record<string, string>>) => string

/** Minimal host face the Routes workbench requires. */
export interface WikiRoutesFace {
  readonly route: (request: WikiRouteApiRequest, signal?: AbortSignal) => Promise<WikiRouteApiValue>
  readonly routesGet: (signal?: AbortSignal) => Promise<WikiRoutesValue>
  readonly routesSave: (request: WikiRoutesSaveRequest, signal?: AbortSignal) => Promise<WikiRoutesValue>
  readonly notify: (text: string, tone: 'success' | 'warning') => void
}

/** Props of {@link WikiRoutesPanel}. */
export interface WikiRoutesPanelProps {
  readonly t: WikiTranslate
  readonly face: WikiRoutesFace
  readonly onOpenPage: (path: string) => void
  readonly onFailure: (message: string) => void
}

/** Editable form state for one `routes.yml` rule. */
interface RuleDraft {
  readonly id: string
  readonly description: string
  readonly enabled: boolean
  readonly workspace: string
  readonly keywords: string
  readonly tags: string
  readonly pages: string
  readonly mode: WikiRouteMode
  readonly priority: string
}

/** Locale key for each routing signal family. */
const REASON_KEYS: Record<WikiRouteReasonKind, WikiLocaleKey> = {
  rule: 'reasonRule',
  title: 'reasonTitle',
  alias: 'reasonAlias',
  tag: 'reasonTag',
  slug: 'reasonSlug',
  body: 'reasonBody',
  fts: 'reasonFts',
  link: 'reasonLink',
}

/** Tag tone highlighting each routing signal family. */
function reasonTone(kind: WikiRouteReasonKind): TagTone {
  if (kind === 'rule') return 'accent'
  if (kind === 'title' || kind === 'alias') return 'success'
  if (kind === 'link') return 'warning'
  return 'outline'
}

/** Split comma-separated input into trimmed non-empty strings. */
function splitList(raw: string): readonly string[] {
  return raw.split(',').map(item => item.trim()).filter(Boolean)
}

/** Build an empty rule draft for the inline rule creator. */
function blankRuleDraft(): RuleDraft {
  return {
    id: '',
    description: '',
    enabled: true,
    workspace: '',
    keywords: '',
    tags: '',
    pages: '',
    mode: 'summary',
    priority: '0',
  }
}

/** Convert a stored rule to editable form fields. */
function draftFromRule(rule: WikiRouteRulePayload): RuleDraft {
  return {
    id: rule.id,
    description: rule.description,
    enabled: rule.enabled,
    workspace: rule.workspace.join(', '),
    keywords: rule.keywords.join(', '),
    tags: rule.tags.join(', '),
    pages: rule.pages.join(', '),
    mode: rule.mode,
    priority: String(rule.priority),
  }
}

/** Convert an editable draft back into a wire rule payload. */
function ruleFromDraft(draft: RuleDraft): WikiRouteRulePayload {
  const parsedPriority = Number.parseInt(draft.priority.trim(), 10)
  return {
    id: draft.id.trim(),
    description: draft.description.trim(),
    enabled: draft.enabled,
    workspace: splitList(draft.workspace),
    keywords: splitList(draft.keywords),
    tags: splitList(draft.tags).map(tag => tag.toLowerCase()),
    pages: splitList(draft.pages),
    mode: draft.mode,
    priority: Number.isFinite(parsedPriority) ? parsedPriority : 0,
  }
}

/** Render the Knowledge Routing Workbench and declarative `routes.yml` editor. */
export function WikiRoutesPanel({ t, face, onOpenPage, onFailure }: WikiRoutesPanelProps): ReactNode {
  const [query, setQuery] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [routing, setRouting] = useState(false)
  const [result, setResult] = useState<WikiRouteApiValue | null>(null)
  const [rules, setRules] = useState<readonly WikiRouteRulePayload[]>([])
  const [revision, setRevision] = useState<string | null>(null)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [ruleDraft, setRuleDraft] = useState<RuleDraft | null>(null)
  const [savingRules, setSavingRules] = useState(false)

  const loadRules = useCallback(async () => {
    try {
      const doc = await face.routesGet()
      setRules(doc.rules)
      setRevision(doc.revision)
    } catch (error: unknown) {
      onFailure(t('loadFailed', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }, [face, onFailure, t])

  useEffect(() => { void loadRules() }, [loadRules])

  const runRoute = async (): Promise<void> => {
    setRouting(true)
    try {
      const answered = await face.route({
        query,
        ...(workspace.trim() === '' ? {} : { workspace: workspace.trim() }),
      })
      setResult(answered)
    } catch (error: unknown) {
      onFailure(t('searchFailed', { reason: error instanceof Error ? error.message : String(error) }))
    } finally {
      setRouting(false)
    }
  }

  const persistRules = async (nextRules: readonly WikiRouteRulePayload[]): Promise<void> => {
    setSavingRules(true)
    try {
      const saved = await face.routesSave({ rules: nextRules, expectedRevision: revision })
      setRules(saved.rules)
      setRevision(saved.revision)
      setRuleDraft(null)
      setEditingIndex(null)
      face.notify(t('rulesSaved', { count: String(saved.rules.length) }), 'success')
    } catch (error: unknown) {
      onFailure(t('saveFailed', { reason: error instanceof Error ? error.message : String(error) }))
    } finally {
      setSavingRules(false)
    }
  }

  const commitRuleDraft = async (): Promise<void> => {
    /* v8 ignore next -- commit button renders only while ruleDraft is open. */
    if (ruleDraft === null) return
    const built = ruleFromDraft(ruleDraft)
    const next = editingIndex === null
      ? [...rules, built]
      : rules.map((item, idx) => (idx === editingIndex ? built : item))
    await persistRules(next)
  }

  return (
    <div className={css.columns}>
      <section className={css.workbenchCard}>
        <h2 className={css.sectionTitle}>{t('routesTitle')}</h2>
        <p className={css.hint}>{t('routesIntro')}</p>
        <div className={css.fieldRow}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('routeQueryLabel')}</span>
            <Input
              value={query}
              placeholder={t('routeQueryPlaceholder')}
              onChange={(event) => { setQuery(event.target.value) }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void runRoute()
              }}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('routeWorkspaceLabel')}</span>
            <Input
              value={workspace}
              placeholder={t('routeWorkspacePlaceholder')}
              onChange={(event) => { setWorkspace(event.target.value) }}
            />
          </label>
        </div>
        <div className={css.actions}>
          <Button variant="primary" disabled={routing} onClick={() => { void runRoute() }}>
            {routing ? t('routeRunning') : t('routeRun')}
          </Button>
        </div>

        {routing && (
          <p className={css.placeholder}><StateDot state="ongoing" /><span>{t('routeRunning')}</span></p>
        )}
        {!routing && result !== null && result.hits.length === 0 && (
          <p className={css.placeholder}>{t('routeNone')}</p>
        )}
        {!routing && result !== null && result.hits.length > 0 && (
          <>
            <ul className={css.hits}>
              {result.hits.map(hit => (
                <li key={hit.path}>
                  <button
                    type="button"
                    className={css.hit}
                    onClick={() => { onOpenPage(hit.path) }}
                  >
                    <span className={css.hitHead}>
                      <FileTypeIcon path={hit.path} size={14} />
                      <span className={css.rowTitle}>{hit.title}</span>
                      <Tag tone={hit.mode === 'full' ? 'accent' : 'quiet'}>
                        {hit.mode === 'full' ? t('routeModeFull') : t('routeModeSummary')}
                      </Tag>
                      <Tag tone="outline">{t('routeScore', { score: String(hit.score) })}</Tag>
                      {hit.disputed && <Tag tone="danger">{t('routeDisputed')}</Tag>}
                    </span>
                    <PathLabel path={hit.path} className={css.hitPath} />
                    <span className={css.pills}>
                      {hit.reasons.map((reason, idx) => (
                        <Tag key={`${reason.kind}:${String(idx)}`} tone={reasonTone(reason.kind)}>
                          {`${t(REASON_KEYS[reason.kind])}: ${reason.detail}`}
                        </Tag>
                      ))}
                    </span>
                    {hit.excerpt !== '' && <span className={css.hitExcerpt}>{hit.excerpt}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {result.previewText !== '' && (
              <div className={css.sourcePanel}>
                <div className={css.sourceHead}>
                  <span className={css.fieldLabel}>{t('routePreviewTitle')}</span>
                  {result.truncated && <span className={css.hint}>{t('routeTruncated')}</span>}
                </div>
                <pre className={css.sourceText}>{result.previewText}</pre>
              </div>
            )}
          </>
        )}
      </section>

      <section className={css.section}>
        <div className={css.healthHead}>
          <h3 className={css.sectionTitle}>{t('rulesTitle')}</h3>
          <Button
            variant="outline"
            onClick={() => {
              setEditingIndex(null)
              setRuleDraft(blankRuleDraft())
            }}
          >
            {t('rulesAdd')}
          </Button>
        </div>

        {ruleDraft !== null && (
          <div className={css.editor}>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('ruleId')}</span>
                <Input
                  value={ruleDraft.id}
                  placeholder={t('ruleIdPlaceholder')}
                  onChange={(event) => {
                    const id = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, id }))
                  }}
                />
              </label>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('ruleDescription')}</span>
                <Input
                  value={ruleDraft.description}
                  placeholder={t('ruleDescriptionPlaceholder')}
                  onChange={(event) => {
                    const description = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, description }))
                  }}
                />
              </label>
            </div>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('ruleWorkspace')}</span>
                <Input
                  value={ruleDraft.workspace}
                  placeholder={t('ruleWorkspacePlaceholder')}
                  onChange={(event) => {
                    const nextWs = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, workspace: nextWs }))
                  }}
                />
              </label>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('ruleKeywords')}</span>
                <Input
                  value={ruleDraft.keywords}
                  placeholder={t('ruleKeywordsPlaceholder')}
                  onChange={(event) => {
                    const keywords = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, keywords }))
                  }}
                />
              </label>
            </div>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('ruleTags')}</span>
                <Input
                  value={ruleDraft.tags}
                  placeholder={t('ruleTagsPlaceholder')}
                  onChange={(event) => {
                    const tags = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, tags }))
                  }}
                />
              </label>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('rulePages')}</span>
                <Input
                  value={ruleDraft.pages}
                  placeholder={t('rulePagesPlaceholder')}
                  onChange={(event) => {
                    const pages = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, pages }))
                  }}
                />
              </label>
            </div>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('ruleMode')}</span>
                <select
                  className={css.select}
                  value={ruleDraft.mode}
                  onChange={(event) => {
                    const mode: WikiRouteMode = event.target.value === 'full' ? 'full' : 'summary'
                    setRuleDraft(current => (current === null ? null : { ...current, mode }))
                  }}
                >
                  <option value="summary">{t('routeModeSummary')}</option>
                  <option value="full">{t('routeModeFull')}</option>
                </select>
              </label>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t('rulePriority')}</span>
                <Input
                  value={ruleDraft.priority}
                  onChange={(event) => {
                    const priority = event.target.value
                    setRuleDraft(current => (current === null ? null : { ...current, priority }))
                  }}
                />
              </label>
            </div>
            <div className={css.actions}>
              <Button variant="primary" disabled={savingRules} onClick={() => { void commitRuleDraft() }}>
                {savingRules ? t('saving') : t('rulesSave')}
              </Button>
              <Button variant="ghost" onClick={() => { setRuleDraft(null); setEditingIndex(null) }}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        )}

        {rules.length === 0 ? (
          <p className={css.placeholder}>{t('rulesEmpty')}</p>
        ) : (
          <ul className={css.hits}>
            {rules.map((rule, index) => (
              <li key={rule.id} className={css.ruleCard}>
                <div className={css.ruleHead}>
                  <span className={css.rowTitle}>{rule.id}</span>
                  <Tag tone={rule.mode === 'full' ? 'accent' : 'quiet'}>
                    {rule.mode === 'full' ? t('routeModeFull') : t('routeModeSummary')}
                  </Tag>
                  <Pill
                    active={rule.enabled}
                    onClick={() => {
                      const toggled = rules.map((item, idx) => (idx === index ? { ...item, enabled: !item.enabled } : item))
                      void persistRules(toggled)
                    }}
                  >
                    {rule.enabled ? t('ruleEnabled') : t('ruleDisabled')}
                  </Pill>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditingIndex(index)
                      setRuleDraft(draftFromRule(rule))
                    }}
                  >
                    {t('edit')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => { void persistRules(rules.filter((_, idx) => idx !== index)) }}
                  >
                    {t('ruleRemove')}
                  </Button>
                </div>
                {rule.description !== '' && <p className={css.hint}>{rule.description}</p>}
                <div className={css.pills}>
                  {rule.pages.map(target => <Tag key={target} tone="outline">{target}</Tag>)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

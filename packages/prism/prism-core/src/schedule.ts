/**
 * The curator rows over the host schedule service, read structurally.
 *
 * The schedule service keeps its real deployment shape; this package narrows
 * only the three calls it makes (create, catalog, edit), so a composition
 * without the service loses the rows and nothing else, and the tests can
 * mount a stub under the same key without a stand-in package.
 *
 * @module @prism/prism-core/schedule
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** One curator row as this package reads it from the schedule catalog. */
export interface CuratorRowEntry {
  /** Stable row id, minted by the schedule service. */
  readonly id: string
  /** The ownership marker: this package's rows carry its two fixed titles. */
  readonly title: string
  /** The prompt delivered on every fire. */
  readonly prompt: string
  /** The daily timing this package requested, as stored. */
  readonly timing?: { readonly kind?: string; readonly daily?: { readonly time?: string; readonly time_zone?: string } }
  /** Lifecycle state, when the service exposes one. */
  readonly status?: string
  /** The delivery target; an owned row reserves one session id. */
  readonly target?: { readonly kind?: string; readonly sessionId?: SessionId }
}

/** The create request this package issues for one owned row. */
export interface CuratorRowRequest {
  /** The fixed ownership title. */
  readonly title: string
  /** The curator brief delivered on every fire. */
  readonly prompt: string
  /** Daily timing at the configured hour in the host time zone. */
  readonly timing: { readonly kind: 'daily'; readonly daily: { readonly time: string; readonly time_zone: string } }
  /** One reserved session; the first delivery creates it and the rest reuse it. */
  readonly target: { readonly kind: 'new_once' }
}

/** The schedule surface this package uses. */
export interface ScheduleView {
  /** Create one row. */
  create(request: CuratorRowRequest): Promise<CuratorRowEntry>
  /** Every catalog entry, owned rows among them. */
  catalog(): Promise<readonly CuratorRowEntry[]>
  /** Delete one row by id. */
  edit(request: { readonly id: string; readonly action: 'delete' }): Promise<unknown>
}

/**
 * Read the schedule surface structurally; absent when the composition ships none.
 * @param ctx - the context whose schedule service backs the rows.
 * @returns the narrowed view, or `undefined` without the service.
 */
export function scheduleViewOf(ctx: Context): ScheduleView | undefined {
  const value: unknown = ctx.get('schedule')
  if (typeof value !== 'object' || value === null) return undefined
  const create = (value as { create?: (request: CuratorRowRequest) => Promise<CuratorRowEntry> }).create
  const catalog = (value as { catalog?: () => Promise<readonly CuratorRowEntry[]> }).catalog
  const edit = (value as { edit?: (request: { readonly id: string; readonly action: 'delete' }) => Promise<unknown> }).edit
  if (typeof create !== 'function' || typeof catalog !== 'function' || typeof edit !== 'function') return undefined
  return {
    create: request => create.call(value, request),
    catalog: () => catalog.call(value),
    edit: request => edit.call(value, request),
  }
}

/** The fixed title of the memory curator row. */
export const MEMORY_CURATOR_TITLE = 'Prism memory curator'

/** The fixed title of the wiki curator row. */
export const WIKI_CURATOR_TITLE = 'Prism wiki curator'

/**
 * The memory curator brief: the prompt every memory row delivers.
 * @returns the brief text.
 */
export function memoryCuratorBrief(): string {
  return [
    'You are the Prism memory curator. This turn is a scheduled inspection of the memory store, not a request from a person.',
    'The result of this run arrives in your next message as a notice.',
    'Write a short digest for the operator: one line per check with its count and its denominator, what the pass changed, and what needs an operator decision with its /memory command.',
    'Do not call any tool and do not write memory in this session: it only reports.',
    'Reply in the language of the records named in the notice; reply in English when there are none.',
  ].join(' ')
}

/**
 * The wiki curator brief: the prompt every wiki row delivers.
 * @returns the brief text.
 */
export function wikiCuratorBrief(): string {
  return [
    'You are the Prism wiki curator. This turn is a scheduled inspection of the knowledge vault, not a request from a person.',
    'The result of this run arrives in your next message as a notice.',
    'Write a short digest for the operator: one line per finding kind with its count and its denominator over pages and sources, the pending review candidates, and what needs an operator decision with its /wiki command.',
    'Do not call any tool and do not write a page in this session: it only reports.',
    'Reply in English.',
  ].join(' ')
}

/** One sibling plugin's curator row definition. */
export interface CuratorSibling {
  /** The fixed ownership title. */
  readonly title: string
  /** The brief the row delivers. */
  readonly brief: string
  /** Whether the sibling's service is provided on this context. */
  readonly present: boolean
}

/** What one ensure pass did for one sibling row. */
export interface CuratorRowOutcome {
  /** The sibling the row belongs to. */
  readonly sibling: CuratorSibling
  /** `created`, `kept`, `deleted`, or `unscheduled` (feature off or sibling absent). */
  readonly action: 'created' | 'kept' | 'deleted' | 'unscheduled'
  /** The row after the pass, when one exists. */
  readonly entry: CuratorRowEntry | undefined
}

/**
 * The host time zone name the daily rows fire in.
 * @returns the IANA zone of this process.
 */
export function hostTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone
}

/**
 * Drive one sibling's row to the configured state.
 *
 * The title is the ownership marker: a row with it is this package's, so an
 * unset hour or an absent sibling deletes it, while a present row is never
 * rewritten — an operator's own edits to the timing or prompt win.
 * @param schedule - the schedule surface.
 * @param sibling - the sibling whose row is ensured.
 * @param hour - the configured curator hour; `undefined` keeps scheduling off.
 * @param timeZone - the host time zone the daily time fires in.
 * @returns what the pass did and the row that exists afterwards.
 */
export async function ensureCuratorRow(
  schedule: ScheduleView,
  sibling: CuratorSibling,
  hour: number | undefined,
  timeZone: string,
): Promise<CuratorRowOutcome> {
  const entries = await schedule.catalog()
  // A title has at most one owned row; an earlier race that minted two is
  // repaired here by deleting every duplicate beyond the first, so no
  // untracked reserved session can bypass the curator-session exclusions.
  const ownedRows = entries.filter(entry => entry.title === sibling.title)
  for (const extra of ownedRows.slice(1)) {
    await schedule.edit({ id: extra.id, action: 'delete' })
  }
  const owned = ownedRows[0]
  if (!sibling.present || hour === undefined) {
    if (owned === undefined) return { sibling, action: 'unscheduled', entry: undefined }
    await schedule.edit({ id: owned.id, action: 'delete' })
    return { sibling, action: 'deleted', entry: undefined }
  }
  if (owned !== undefined) return { sibling, action: 'kept', entry: owned }
  const entry = await schedule.create({
    title: sibling.title,
    prompt: sibling.brief,
    timing: { kind: 'daily', daily: { time: `${String(hour).padStart(2, '0')}:00:00`, time_zone: timeZone } },
    target: { kind: 'new_once' },
  })
  return { sibling, action: 'created', entry }
}

/**
 * The lifecycle states of the owned rows, for the `/prism` report.
 * @param ctx - the context whose schedule service backs the rows.
 * @returns one line per curator title with the row's state on this context.
 */
export async function curatorRowStates(ctx: Context): Promise<readonly { readonly title: string; readonly state: string }[]> {
  const schedule = scheduleViewOf(ctx)
  if (schedule === undefined) {
    return [
      { title: MEMORY_CURATOR_TITLE, state: 'unavailable (no schedule service)' },
      { title: WIKI_CURATOR_TITLE, state: 'unavailable (no schedule service)' },
    ]
  }
  const entries = await schedule.catalog()
  return [MEMORY_CURATOR_TITLE, WIKI_CURATOR_TITLE].map((title) => {
    const owned = entries.find(entry => entry.title === title)
    if (owned === undefined) return { title, state: 'no row' }
    return { title, state: owned.status ?? 'active' }
  })
}

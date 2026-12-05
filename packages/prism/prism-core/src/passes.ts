/**
 * The curator passes: one sibling inspection per delivery, reported as one
 * notice frame.
 *
 * The sibling services are read structurally, the same way the schedule view
 * is: the memory plugin's dream pass and the wiki vault's lint are narrowed to
 * the calls this package makes, so a composition without either sibling simply
 * has no row, and the tests mount stubs under the same keys without stand-in
 * packages. A pass owns no store of its own — every number it reports comes
 * from the sibling's own result.
 *
 * @module @prism/prism-core/passes
 */

import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'

/** One hygiene pass folded into the dream report, as this package reads it. */
export interface MemoryMaintenanceView {
  /** Live records past their deadline. */
  readonly expired: readonly string[]
  /** Near-duplicate pairs merged away. */
  readonly duplicates: readonly { readonly keep: string; readonly drop: string; readonly similarity: number }[]
  /** Archived records dropped at capacity. */
  readonly evicted: readonly string[]
  /** Records whose supersede links no longer resolve. */
  readonly orphaned: readonly string[]
  /** Records whose derivation parents no longer resolve. */
  readonly orphanedParents: readonly string[]
  /** Live records before the pass. */
  readonly totalBefore: number
  /** Live records after the pass. */
  readonly totalAfter: number
}

/** One consolidation pass, as this package reads it. */
export interface MemoryDreamView {
  /** Whether the pass wrote anything. */
  readonly applied: boolean
  /** New-material records the pass looked at. */
  readonly scanned: number
  /** Claims confirmed by more than one conversation. */
  readonly corroborated: readonly { readonly id: string; readonly corroborations: number }[]
  /** Topic digests written or planned. */
  readonly topics: readonly unknown[]
  /** Unresolved contradictions, for a person to settle. */
  readonly conflicts: readonly { readonly left: string; readonly right: string; readonly similarity: number }[]
  /** Contradictions settled by recency. */
  readonly resolved: readonly { readonly left: string; readonly right: string; readonly similarity: number }[]
  /** Pending claims promoted on corroboration. */
  readonly promoted: readonly string[]
  /** The hygiene pass that ran after this one. */
  readonly maintenance: MemoryMaintenanceView | null
  /** The journal record this pass wrote. */
  readonly journalId: string | null
  /** The daily reflection record this pass wrote. */
  readonly reflectionId: string | null
}

/** The memory plugin's curator view. */
export interface MemoryCuratorView {
  /** Run the consolidation pass, committing it. */
  dream(options: { readonly apply: boolean }): Promise<MemoryDreamView>
  /** Every record, for the approval denominator and for promotion text lookup. */
  all(): readonly { readonly id: string; readonly status: string; readonly text: string }[]
}

/**
 * Read the memory plugin's curator view structurally; absent without the plugin.
 * @param ctx - the context whose memory service backs the pass.
 * @returns the narrowed view, or `undefined` without the plugin.
 */
export function memoryCuratorViewOf(ctx: Context): MemoryCuratorView | undefined {
  const value: unknown = ctx.get('prismMemory')
  if (typeof value !== 'object' || value === null) return undefined
  const dream = (value as { dream?: (options: { readonly apply: boolean }) => Promise<MemoryDreamView> }).dream
  const all = (value as { all?: () => readonly { readonly id: string; readonly status: string; readonly text: string }[] }).all
  if (typeof dream !== 'function' || typeof all !== 'function') return undefined
  return {
    dream: options => dream.call(value, options),
    all: () => all.call(value),
  }
}

/** One vault health finding, as this package reads it. */
export interface WikiLintFindingView {
  /** Which class of defect this is. */
  readonly kind: string
  /** The page to open, or null for a vault-wide finding. */
  readonly page: string | null
  /** One line naming the defect. */
  readonly detail: string
}

/** One vault health report, as this package reads it. */
export interface WikiLintView {
  /** Pages examined. */
  readonly pages: number
  /** Raw sources examined. */
  readonly sources: number
  /** Everything the pass found. */
  readonly findings: readonly WikiLintFindingView[]
}

/** One review candidate, as this package reads it. */
export interface WikiCandidateView {
  /** Short display title. */
  readonly title: string
  /** ISO-8601 creation timestamp. */
  readonly createdAt: string
  /** Approval lifecycle state. */
  readonly status: string
}

/** The wiki plugin's curator view. */
export interface WikiCuratorView {
  /** Run the vault health pass. */
  lint(): Promise<WikiLintView>
  /** Every review candidate. */
  candidates(): Promise<readonly WikiCandidateView[]>
  /** Queue one pending review candidate with an explicit origin. */
  addCandidate(input: {
    readonly title: string
    readonly summary: string
    readonly sourceKind: 'flag' | 'memory'
    readonly sourceRef: string | null
    readonly workspace: string | null
  }): Promise<unknown>
  /** Dispatch one review agent; used only when the deployment turned auto-review on. */
  dispatchReview(request: { readonly kind: 'lint' }): Promise<{ readonly sessionId: string }>
}

/**
 * Read the wiki plugin's curator view structurally; absent without the plugin.
 * @param ctx - the context whose vault service backs the pass.
 * @returns the narrowed view, or `undefined` without the plugin.
 */
export function wikiCuratorViewOf(ctx: Context): WikiCuratorView | undefined {
  const value: unknown = ctx.get('wikiVault')
  if (typeof value !== 'object' || value === null) return undefined
  const lint = (value as { lint?: () => Promise<WikiLintView> }).lint
  const candidates = (value as { candidates?: () => Promise<readonly WikiCandidateView[]> }).candidates
  const add = (value as {
    addCandidate?: (input: {
      readonly title: string
      readonly summary: string
      readonly sourceKind: 'flag' | 'memory'
      readonly sourceRef: string | null
      readonly workspace: string | null
    }) => Promise<unknown>
  }).addCandidate
  const dispatch = (value as { dispatchReview?: (request: { readonly kind: 'lint' }) => Promise<{ readonly sessionId: string }> }).dispatchReview
  if (typeof lint !== 'function' || typeof candidates !== 'function' || typeof add !== 'function' || typeof dispatch !== 'function') {
    return undefined
  }
  return {
    lint: () => lint.call(value),
    candidates: () => candidates.call(value),
    addCandidate: input => add.call(value, input),
    dispatchReview: request => dispatch.call(value, request),
  }
}

/** What one pass produced for the frame. */
export interface PassReport {
  /** The operator-facing report text. */
  readonly text: string
  /** The one-line summary carried by the frame source. */
  readonly summary: string
}

/** How many conflict texts and candidate titles a frame lists before truncating. */
const FRAME_LIST_CAP = 5

/** Characters of a promoted claim's text a wiki candidate title keeps. */
const PROMOTION_TITLE_CHARS = 60

/**
 * Run the memory pass and render its report, filing each promoted claim as one
 * wiki review candidate when the deployment turned promotion on and the wiki
 * sibling is present.
 * @param memory - the narrowed memory view.
 * @param promotion - promotion switch and the wiki view to file into.
 * @returns the report text and summary.
 */
export async function runMemoryPass(
  memory: MemoryCuratorView,
  promotion: {
    /** Whether promoted claims are filed as wiki candidates. */
    readonly promotion: boolean
    /** The narrowed wiki view, absent without the plugin. */
    readonly wiki: WikiCuratorView | undefined
  },
): Promise<PassReport> {
  const report = await memory.dream({ apply: true })
  const records = memory.all()
  const pending = records.filter(record => record.status === 'pending').length
  const lines = [
    `Memory curator pass (applied: ${report.applied}).`,
    `- consolidation window: scanned ${report.scanned} new-material records`,
    `- corroborated claims: ${report.corroborated.length}`,
    `- promoted pending claims: ${report.promoted.length}`,
    `- contradictions resolved by recency: ${report.resolved.length}`,
    `- contradictions unresolved, needing an operator: ${report.conflicts.length}`,
    ...report.conflicts.slice(0, FRAME_LIST_CAP).map(conflict => `  - ${conflict.left} <-> ${conflict.right}`),
    `- topic digests: ${report.topics.length}`,
    `- records pending approval: ${pending} of ${records.length}`,
  ]
  const maintenance = report.maintenance
  if (maintenance === null) {
    lines.push('- hygiene pass: not run')
  } else {
    lines.push(
      `- hygiene pass: archived ${maintenance.expired.length} expired, merged ${maintenance.duplicates.length} duplicate pairs, evicted ${maintenance.evicted.length}; live records ${maintenance.totalBefore} -> ${maintenance.totalAfter}`,
    )
    if (maintenance.orphaned.length > 0) lines.push(`- records with dangling supersede links: ${maintenance.orphaned.length}`)
    if (maintenance.orphanedParents.length > 0) lines.push(`- records with dangling derivation parents: ${maintenance.orphanedParents.length}`)
  }
  if (report.journalId !== null) lines.push(`- journal: ${report.journalId}`)
  if (report.reflectionId !== null) lines.push(`- reflection: ${report.reflectionId}`)
  const wiki = promotion.wiki
  const promoted = promotion.promotion && wiki !== undefined
    ? await filePromotions(memory, wiki, report.promoted)
    : { filed: 0, failures: [] as readonly string[] }
  if (!promotion.promotion) {
    lines.push('- promoted to wiki candidates: not run (wikiPromotion is off)')
  } else if (wiki === undefined) {
    lines.push('- promoted to wiki candidates: not run (the wiki plugin is absent)')
  } else {
    lines.push(`- promoted to wiki candidates: ${promoted.filed} of ${report.promoted.length}`)
    for (const failure of promoted.failures.slice(0, FRAME_LIST_CAP)) {
      lines.push(`  - promotion failed: ${failure}`)
    }
  }
  const summary = report.conflicts.length > 0
    ? `memory pass ran, ${report.conflicts.length} unresolved contradictions`
    : 'memory pass ran clean'
  return { text: lines.join('\n'), summary }
}

/**
 * File each promoted memory record as one pending wiki review candidate with
 * the `memory` origin. A record whose id no longer resolves is skipped; one
 * whose filing fails is named in the report without failing the pass.
 * @param memory - the narrowed memory view the promoted ids belong to.
 * @param wiki - the narrowed wiki view, absent without the plugin.
 * @param promoted - the ids the dream pass promoted.
 * @returns how many candidates were filed and each failure's text.
 */
async function filePromotions(
  memory: MemoryCuratorView,
  wiki: WikiCuratorView | undefined,
  promoted: readonly string[],
): Promise<{ readonly filed: number; readonly failures: readonly string[] }> {
  const failures: string[] = []
  if (wiki === undefined || promoted.length === 0) return { filed: 0, failures }
  const byId = new Map(memory.all().map(record => [record.id, record]))
  let filed = 0
  for (const id of promoted) {
    const record = byId.get(id)
    if (record === undefined) continue
    const claim = record.text.trim()
    const title = claim.length <= PROMOTION_TITLE_CHARS ? claim : `${claim.slice(0, PROMOTION_TITLE_CHARS)}…`
    try {
      await wiki.addCandidate({
        title,
        summary: record.text,
        sourceKind: 'memory',
        sourceRef: id,
        workspace: null,
      })
      filed += 1
    } catch (cause) {
      /* v8 ignore next -- addCandidate rejections are Errors; the string arm is a defensive fallback */
      failures.push(cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause))
    }
  }
  return { filed, failures }
}

/**
 * Run the wiki pass and render its report, dispatching one lint review when
 * the deployment turned auto-review on and findings exist.
 * @param wiki - the narrowed wiki view.
 * @param autoReview - whether a finding-bearing pass dispatches one lint review.
 * @returns the report text and summary.
 */
export async function runWikiPass(wiki: WikiCuratorView, autoReview: boolean): Promise<PassReport> {
  const lint = await wiki.lint()
  const candidates = await wiki.candidates()
  const pending = candidates.filter(candidate => candidate.status === 'pending')
  const byKind = new Map<string, number>()
  for (const finding of lint.findings) {
    byKind.set(finding.kind, (byKind.get(finding.kind) ?? 0) + 1)
  }
  const kindLine = byKind.size === 0
    ? 'no findings'
    : [...byKind.entries()].map(([kind, count]) => `${kind} ×${count}`).join(', ')
  const oldest = [...pending].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  const lines = [
    `Wiki curator pass: ${lint.findings.length} findings over ${lint.pages} pages and ${lint.sources} sources (${kindLine}).`,
    `- pending review candidates: ${pending.length} of ${candidates.length}`,
    ...oldest.slice(0, FRAME_LIST_CAP).map(candidate => `  - ${candidate.title}`),
  ]
  let summary: string
  if (lint.findings.length === 0 || !autoReview) {
    lines.push(`- lint review: not dispatched (${lint.findings.length === 0 ? 'no findings' : 'wikiCuratorAutoReview is off'})`)
    summary = `wiki pass ran, ${lint.findings.length} findings, ${pending.length} pending candidates`
  } else {
    const receipt = await wiki.dispatchReview({ kind: 'lint' })
    lines.push(`- lint review: dispatched to session ${receipt.sessionId}`)
    summary = `wiki pass ran, ${lint.findings.length} findings, lint review dispatched`
  }
  return { text: lines.join('\n'), summary }
}

/** The schedule service stamps its management notices with this prefix; deliveries carry none. */
const SCHEDULE_NOTICE_PREFIX = '[SCHEDULE CHANGE]'

/**
 * Model-visible text of one message.
 * @param message - the message to read.
 * @returns every text block joined.
 */
export function messageText(message: UserMessage): string {
  return message.content.map(block => block.type === 'text' ? block.text : '').join('')
}

/**
 * Whether one message is a schedule delivery this package should react to:
 * schedule-sourced, and not one of the schedule service's own change notices.
 * @param message - the pre-step message to classify.
 * @returns whether the message is a task delivery.
 */
export function isScheduleDelivery(message: UserMessage): boolean {
  if (message.source.kind !== 'schedule') return false
  return !messageText(message).startsWith(SCHEDULE_NOTICE_PREFIX)
}

/**
 * Build the notice frame one pass reports through.
 * @param text - the report text.
 * @param summary - the one-line summary.
 * @returns the frame appended to the curator step.
 */
export function curatorFrame(text: string, summary: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'prism-core', form: 'notice', summary },
  })
}

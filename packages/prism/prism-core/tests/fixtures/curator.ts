/**
 * The curator fixture: a stub schedule service, stub sibling services under
 * the keys the structural views read, and the drivers the curator specs share.
 *
 * The stubs are legitimate exactly because the production code reads the
 * siblings structurally: the narrowed views are the package's own types, and
 * these classes satisfy them under the same service keys.
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type Inbox, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, checkSessionLog, SessionId, type UserMessage } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MemoryDreamView, MemoryCuratorView, WikiCuratorView, WikiLintFindingView } from '../../src/passes.ts'
import type { CuratorRowEntry, CuratorRowRequest } from '../../src/schedule.ts'

/**
 * One in-memory schedule service: rows live in a map, each create reserves a
 * fresh session id, and the map is the spec's assertion surface.
 */
export class StubScheduleService extends Service {
  /** Every row, by id. */
  readonly rows = new Map<string, CuratorRowEntry>()

  /** Receipts of every delete edit. */
  readonly deletedIds: string[] = []

  private sequence = 0

  /**
   * @param ctx - Owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'schedule')
  }

  /**
   * Store one row and reserve its session.
   * @param request - the row definition.
   * @returns the stored entry with its reserved session id.
   */
  create(request: CuratorRowRequest): Promise<CuratorRowEntry> {
    this.sequence += 1
    const entry: CuratorRowEntry = {
      id: `curator-${String(this.sequence)}`,
      title: request.title,
      prompt: request.prompt,
      timing: request.timing,
      status: 'active',
      target: { kind: 'new_once', sessionId: SessionId(`curator-session-${String(this.sequence)}`) },
    }
    this.rows.set(entry.id, entry)
    return Promise.resolve(entry)
  }

  /**
   * Every stored row, in insertion order.
   * @returns the catalog.
   */
  catalog(): Promise<readonly CuratorRowEntry[]> {
    return Promise.resolve([...this.rows.values()])
  }

  /**
   * Delete one row by id.
   * @param request - the delete edit.
   * @returns nothing.
   */
  edit(request: { readonly id: string; readonly action: 'delete' }): Promise<unknown> {
    this.deletedIds.push(request.id)
    this.rows.delete(request.id)
    return Promise.resolve(undefined)
  }
}

/** Canned dream result: a clean pass with one unresolved contradiction. */
export function cleanDreamReport(): MemoryDreamView {
  return {
    applied: true,
    scanned: 7,
    corroborated: [{ id: 'm1', corroborations: 2 }],
    topics: [{ title: 'topic' }],
    conflicts: [{ left: 'old claim', right: 'new claim', similarity: 0.8 }],
    resolved: [{ left: 'older claim', right: 'newer claim', similarity: 0.9 }],
    promoted: ['m2'],
    maintenance: {
      expired: ['m3'],
      duplicates: [{ keep: 'm4', drop: 'm5', similarity: 0.95 }],
      evicted: [],
      orphaned: [],
      orphanedParents: [],
      totalBefore: 12,
      totalAfter: 10,
    },
    journalId: 'journal-1',
    reflectionId: null,
  }
}

/**
 * One stub memory service: the dream view returns the canned report, and the
 * spec can make the pass throw.
 */
export class StubMemoryService extends Service implements MemoryCuratorView {
  /** The report the next dream call answers with. */
  report: MemoryDreamView = cleanDreamReport()

  /** The rejection the next dream call throws, when set; a string exercises the non-Error report path. */
  failure: unknown = undefined

  /** Every dream call's `apply` argument, in order. */
  readonly dreamCalls: boolean[] = []

  private readonly records = [
    { id: 'm1', status: 'active', text: 'the default storage backend is sqlite' },
    { id: 'm2', status: 'pending', text: 'routing picks the cheapest healthy provider first' },
    { id: 'm3', status: 'pending', text: 'never commit credentials to the repository' },
  ]

  /**
   * @param ctx - Owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'prismMemory')
  }

  /**
   * Run the canned pass.
   * @param options - whether the pass commits.
   * @returns the canned report.
   */
  dream(options: { readonly apply: boolean }): Promise<MemoryDreamView> {
    this.dreamCalls.push(options.apply)
    const failure = this.failure
    if (failure !== undefined) return Promise.reject(failure instanceof Error ? failure : new Error('sealed store'))
    return Promise.resolve(this.report)
  }

  /**
   * The canned store.
   * @returns every record.
   */
  all(): readonly { readonly id: string; readonly status: string; readonly text: string }[] {
    return this.records
  }
}

/** Canned lint findings for the stub wiki service. */
export const STUB_FINDINGS: readonly WikiLintFindingView[] = [
  { kind: 'orphan', page: 'wiki/lonely.md', detail: 'no source cites this page' },
  { kind: 'stale', page: 'wiki/old.md', detail: 'cites a retired source' },
]

/**
 * One stub wiki vault service: lint and candidates answer canned data, and
 * dispatchReview records its receipts for the auto-review assertions.
 */
export class StubWikiService extends Service implements WikiCuratorView {
  /** The findings the next lint call answers with. */
  findings: readonly WikiLintFindingView[] = STUB_FINDINGS

  /** Receipts of every dispatch. */
  readonly dispatches: string[] = []

  /** Every addCandidate call's input, in order. */
  readonly addedCandidates: {
    readonly title: string
    readonly summary: string
    readonly sourceKind: 'flag' | 'memory'
    readonly sourceRef: string | null
    readonly workspace: string | null
  }[] = []

  /** The rejection the next addCandidate call throws, when set. */
  addFailure: unknown = undefined

  /**
   * @param ctx - Owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'wikiVault')
  }

  /**
   * Run the canned health pass.
   * @returns three pages and five sources with the canned findings.
   */
  lint(): Promise<{ pages: number; sources: number; findings: readonly WikiLintFindingView[] }> {
    return Promise.resolve({ pages: 3, sources: 5, findings: this.findings })
  }

  /**
   * The canned candidates: two pending, one rejected.
   * @returns the candidate list.
   */
  candidates(): Promise<readonly { title: string; createdAt: string; status: string }[]> {
    return Promise.resolve([
      { title: 'Newer candidate', createdAt: '2026-12-02T00:00:00.000Z', status: 'pending' },
      { title: 'Older candidate', createdAt: '2026-12-01T00:00:00.000Z', status: 'pending' },
      { title: 'Settled candidate', createdAt: '2026-11-30T00:00:00.000Z', status: 'rejected' },
    ])
  }

  /**
   * Record one candidate filing.
   * @param input - the candidate's origin fields.
   * @returns nothing; the stub keeps only the call record.
   */
  addCandidate(input: {
    readonly title: string
    readonly summary: string
    readonly sourceKind: 'flag' | 'memory'
    readonly sourceRef: string | null
    readonly workspace: string | null
  }): Promise<unknown> {
    const failure = this.addFailure
    if (failure !== undefined) return Promise.reject(failure instanceof Error ? failure : new Error('queue refused the candidate'))
    this.addedCandidates.push(input)
    return Promise.resolve(undefined)
  }

  /**
   * Record one dispatch receipt.
   * @param _request - the lint dispatch request.
   * @returns the receipt with the review session id.
   */
  dispatchReview(_request: { readonly kind: 'lint' }): Promise<{ readonly sessionId: string }> {
    const sessionId = `wiki-review-${String(this.dispatches.length + 1)}`
    this.dispatches.push(sessionId)
    return Promise.resolve({ sessionId })
  }
}

/**
 * Mount the stub schedule and both sibling stubs on one context; the Service
 * base registers each against the context at construction.
 * @param ctx - a context the caller owns.
 * @returns the stub instances for the spec's assertions.
 */
export function mountStubs(ctx: Context): {
  readonly schedule: StubScheduleService
  readonly memory: StubMemoryService
  readonly wiki: StubWikiService
} {
  return {
    schedule: new StubScheduleService(ctx),
    memory: new StubMemoryService(ctx),
    wiki: new StubWikiService(ctx),
  }
}

/** The Memory provider backing fixture sessions; Memory data holds no external resources. */
const fixtureData = new MemorySessionDataService(new Context())

/**
 * One writable Session over fresh in-memory data for a hand-built agent identity.
 * @param id - the session identity.
 * @returns the independent Session.
 */
function fixtureSession(id: SessionId): Session {
  return Session.fromData(new ArraySessionData(
    checkSessionLog(id, buildSessionHeader(id), [], undefined, 'snapshot'),
    fixtureData,
  ), { mode: 'create' })
}

/**
 * One hand-built agent identity for the pre-step waterfall.
 * @param id - the session identity.
 * @returns a live agent handle.
 */
export function createAgent(id: string): Agent {
  const sessionId = SessionId(id)
  const reject = (): never => { throw new Error('this fixture Agent does not support Inbox mutation') }
  const inbox: Inbox = {
    nextTurn: [],
    nextStep: [],
    clear: reject,
    append: reject,
    prepend: reject,
    replace: reject,
    remove: reject,
    splice: reject,
  }
  return {
    id: sessionId,
    options: {},
    session: fixtureSession(sessionId),
    model: { current: () => undefined, select: () => {} },
    inbox,
    status: 'idle',
    ctx: new Context(),
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

/**
 * One schedule task delivery.
 * @param text - the delivered prompt text.
 * @returns the message, schedule-sourced.
 */
export function scheduleDelivery(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'schedule' } })
}

/**
 * One of the schedule service's own change notices, which is not a delivery.
 * @returns the notice message, schedule-sourced.
 */
export function scheduleChangeNotice(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: '[SCHEDULE CHANGE]\nA scheduled task involving this session was changed outside this session.' }],
    source: { kind: 'schedule' },
  })
}

/**
 * Run the real `agent/pre-step` waterfall with the given batch.
 * @param ctx - a context with the core service mounted.
 * @param agent - the entering agent.
 * @param messages - the claimed batch.
 * @returns the composed decision.
 */
export async function drivePreStep(ctx: Context, agent: Agent, messages: readonly UserMessage[]): Promise<PreStepDecision> {
  const proposed = [...messages]
  return await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    {
      messages: proposed,
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
      modelSelection: { provider: 'prism-core-test', model: 'prism-core-test' },
    },
    () => Promise.resolve({ kind: 'enter' as const, messages: proposed }),
  )
}

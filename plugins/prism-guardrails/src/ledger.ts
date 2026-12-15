/**
 * The workflow recovery ledger (`ctx.prismGuardrailsLedger`): one small,
 * durable snapshot of the active compose workflow per session.
 *
 * The vehicle reuses the existing event surface. A plugin cannot add a
 * `SessionEventMap` member — the persistence catalog scans only `packages`
 * sources, and experimental plugin records are callable only from
 * `packages/experimental` — so every `workflow_update` call appends an
 * ordinary `user/message` carrying this plugin's own source kind and shadows
 * the previous ledger node with a `surfaceOp: replace`. The surface always
 * holds exactly one current snapshot instead of an accumulating history, and
 * "model-visible ⟺ logged" holds because the snapshot is a durable message.
 *
 * A host-only session projection folds those messages, so the compose section
 * can render the active phase's rules without re-reading the snapshot text.
 * Compaction may shadow the snapshot node like any surface node; the
 * projection folds the committed log, so the state survives and the section
 * re-renders it on the next assembly.
 *
 * @module prism-guardrails/ledger
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z as zod } from 'zod'
import type { ZodType } from 'zod'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
// Type-only: resolves the required ctx.sessionProjections service declaration.
import type {} from '@deepseek-ai/dsh-session-projection'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'

/** Every accepted phase, in workflow order; the phase-selection fallback walks this list backwards. */
export const WORKFLOW_PHASES = [
  'orient',
  'grill',
  'spec',
  'workspace',
  'implement',
  'verify',
  'review',
  'finalize',
  'finish',
] as const

/** The phases the compose workflow moves through; `grill`, `workspace`, `finalize`, and `finish` are full-only. */
export type WorkflowPhase = typeof WORKFLOW_PHASES[number]

/** The complete ledger one `workflow_update` call writes. */
export interface RecoveryLedger {
  /** The feature name this session works on. */
  readonly feature: string | null
  /** The active workflow phase; every update names one. */
  readonly phase: WorkflowPhase
  /** The current task id with a short label. */
  readonly task: string | null
  /** Completed task ids, oldest first. */
  readonly completedTasks: readonly string[]
  /** The next concrete action. */
  readonly next: string | null
  /** Standing user constraints. */
  readonly constraints: readonly string[]
  /** Recent verification conclusions (`command: result`). */
  readonly verification: readonly string[]
  /** Current blockers, including failed commands and ruled-out paths. */
  readonly blockers: readonly string[]
  /** One handoff packet per active agent. */
  readonly agents: readonly string[]
  /** Code-map references (partition names). */
  readonly maps: readonly string[]
}

/** The projection state: the latest ledger with the surface node that carries it. */
export interface LedgerSnapshot {
  /** The latest ledger written by `workflow_update`. */
  readonly ledger: RecoveryLedger
  /**
   * The seq of the `user/message` node that carries this snapshot, as a plain
   * number: checkpoint state is JSON, so the branded `SessionSeq` is restored
   * at the single append site that consumes it.
   */
  readonly nodeSeq: number
}

export type LedgerProjectionState = LedgerSnapshot | null

/** Model-facing update input; absent optional fields mean "empty", so every call replaces the whole ledger. */
export interface WorkflowUpdateInput {
  phase: string
  feature?: string
  task?: string
  completedTasks?: string[]
  next?: string
  constraints?: string[]
  verification?: string[]
  blockers?: string[]
  agents?: string[]
  maps?: string[]
}

/** Scalar fields other than `feature`. */
const MAX_SCALAR_CHARS = 300
const MAX_FEATURE_CHARS = 200
const MAX_LIST_ENTRIES = 10
const MAX_TASK_ENTRIES = 50
const MAX_AGENT_CHARS = 600

/** The message-source kind this plugin owns; declared in {@link MessageSourceMap} below. */
const LEDGER_SOURCE_KIND = 'prism-guardrails-ledger'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'prism-guardrails-ledger': { kind: 'prism-guardrails-ledger'; ledger: RecoveryLedger }
  }
}

declare module '@deepseek-ai/dsh-session-projection' {
  interface SessionProjectionStateMap {
    prismRecoveryLedger: LedgerProjectionState
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    prismGuardrailsLedger: PrismGuardrailsLedgerService
  }
}

/** Checkpoint schema of the projection state; the registry validates every stored checkpoint against it. */
const ledgerStateSchema: ZodType<LedgerProjectionState> = zod.union([
  zod.object({
    ledger: zod.object({
      feature: zod.string().nullable(),
      phase: zod.enum(WORKFLOW_PHASES),
      task: zod.string().nullable(),
      completedTasks: zod.array(zod.string()),
      next: zod.string().nullable(),
      constraints: zod.array(zod.string()),
      verification: zod.array(zod.string()),
      blockers: zod.array(zod.string()),
      agents: zod.array(zod.string()),
      maps: zod.array(zod.string()),
    }),
    nodeSeq: zod.number(),
  }),
  zod.null(),
])

/**
 * Trim and bound one scalar field; empty input collapses to `null`.
 * @param label - the field name the error message names.
 * @param raw - the model-supplied value.
 * @param max - the character cap.
 * @returns the bounded text, or `null` when absent or blank.
 * @throws ToolArgsError when the value exceeds the cap.
 */
function boundText(label: string, raw: string | undefined, max: number): string | null {
  if (raw === undefined) return null
  const text = raw.trim()
  if (text.length === 0) return null
  if (text.length > max) {
    throw new ToolArgsError([`${label} must be at most ${max} characters (got ${text.length})`])
  }
  return text
}

/**
 * Trim, dedupe, and bound one list field; blank entries are dropped.
 * @param label - the field name the error message names.
 * @param raw - the model-supplied entries.
 * @param maxEntries - the entry cap.
 * @param maxChars - the per-entry character cap.
 * @returns the bounded entries in input order.
 * @throws ToolArgsError when the list or an entry exceeds its cap, so the logged snapshot always equals what the model sent.
 */
function boundList(label: string, raw: string[] | undefined, maxEntries: number, maxChars: number): string[] {
  if (raw === undefined) return []
  const seen = new Set<string>()
  const entries: string[] = []
  for (const [index, item] of raw.entries()) {
    const text = item.trim()
    if (text.length === 0 || seen.has(text)) continue
    if (text.length > maxChars) {
      throw new ToolArgsError([`${label}[${index}] must be at most ${maxChars} characters (got ${text.length})`])
    }
    seen.add(text)
    entries.push(text)
    if (entries.length > maxEntries) {
      throw new ToolArgsError([`${label} carries more than ${maxEntries} entries`])
    }
  }
  return entries
}

/**
 * Canonicalize one model-facing update into the durable ledger shape.
 * @param input - the schema-checked tool arguments.
 * @returns the complete replacement ledger.
 * @throws ToolArgsError when a field is over its cap or the phase is unknown.
 */
export function canonicalize(input: WorkflowUpdateInput): RecoveryLedger {
  const phase = input.phase.trim()
  if (!WORKFLOW_PHASES.includes(phase as WorkflowPhase)) {
    throw new ToolArgsError([`phase must be one of ${WORKFLOW_PHASES.join(', ')}, received ${JSON.stringify(input.phase)}`])
  }
  return {
    feature: boundText('feature', input.feature, MAX_FEATURE_CHARS),
    phase: phase as WorkflowPhase,
    task: boundText('task', input.task, MAX_SCALAR_CHARS),
    completedTasks: boundList('completedTasks', input.completedTasks, MAX_TASK_ENTRIES, MAX_SCALAR_CHARS),
    next: boundText('next', input.next, MAX_SCALAR_CHARS),
    constraints: boundList('constraints', input.constraints, MAX_LIST_ENTRIES, MAX_SCALAR_CHARS),
    verification: boundList('verification', input.verification, MAX_LIST_ENTRIES, MAX_SCALAR_CHARS),
    blockers: boundList('blockers', input.blockers, MAX_LIST_ENTRIES, MAX_SCALAR_CHARS),
    agents: boundList('agents', input.agents, MAX_LIST_ENTRIES, MAX_AGENT_CHARS),
    maps: boundList('maps', input.maps, MAX_LIST_ENTRIES, MAX_SCALAR_CHARS),
  }
}

/**
 * Append one non-empty list to the rendered lines.
 * @param lines - the accumulating output lines.
 * @param heading - the list heading.
 * @param entries - the bounded entries.
 */
function pushList(lines: string[], heading: string, entries: readonly string[]): void {
  if (entries.length === 0) return
  lines.push(`${heading}:`)
  for (const entry of entries) lines.push(`- ${entry}`)
}

/**
 * Render the ledger as the snapshot's model-visible text.
 * @param ledger - the canonical ledger.
 * @returns the deterministic text one surface node carries.
 */
export function renderLedgerText(ledger: RecoveryLedger): string {
  const lines: string[] = [
    'Workflow ledger (current snapshot — replace wholesale with workflow_update at every phase transition and task boundary)',
  ]
  if (ledger.feature !== null) lines.push(`feature: ${ledger.feature}`)
  lines.push(`phase: ${ledger.phase}`)
  if (ledger.task !== null) lines.push(`task: ${ledger.task}`)
  if (ledger.completedTasks.length > 0) lines.push(`completed: ${ledger.completedTasks.join(', ')}`)
  if (ledger.next !== null) lines.push(`next: ${ledger.next}`)
  pushList(lines, 'constraints', ledger.constraints)
  pushList(lines, 'verification', ledger.verification)
  pushList(lines, 'blockers', ledger.blockers)
  pushList(lines, 'agents (handoff packets)', ledger.agents)
  pushList(lines, 'maps', ledger.maps)
  return lines.join('\n')
}

/**
 * The projection fold: the latest ledger message wins; every other event returns the same state reference.
 * @param state - the current projection state.
 * @param event - one committed session event.
 * @returns the advanced state.
 */
export function foldLedgerState(state: LedgerProjectionState, event: SessionEvent): LedgerProjectionState {
  if (event.type !== 'user/message') return state
  const source = event.data.source
  if (source.kind !== LEDGER_SOURCE_KIND) return state
  return { ledger: source.ledger, nodeSeq: event.seq }
}

/**
 * Commit one ledger snapshot as a self-replacing surface message.
 * @param session - the owning session.
 * @param ledger - the canonical ledger to write.
 * @param previousNodeSeq - the seq of the snapshot node to shadow, `null` before the first write.
 * @returns whether an existing node was replaced.
 */
function commitLedgerMessage(session: Session, ledger: RecoveryLedger, previousNodeSeq: number | null): boolean {
  const message = createUserMessage({
    content: [{ type: 'text', text: renderLedgerText(ledger) }],
    source: { kind: LEDGER_SOURCE_KIND, ledger },
  })
  if (previousNodeSeq === null) {
    session.append('user/message', message, { surfaceOp: 'append' })
    return false
  }
  const seq = brandNumber<SessionSeq>(previousNodeSeq)
  try {
    session.append('user/message', message, {
      surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
      sourceEventSeqs: [seq],
    })
    return true
  } catch {
    // The previous node may have left the surface through compaction's
    // shadowing; a fresh snapshot appends instead of failing the update.
    session.append('user/message', message, { surfaceOp: 'append' })
    return false
  }
}

/**
 * Durable workflow recovery ledger over one host-only projection.
 *
 * The projection is the read side for the compose section; the
 * `workflow_update` tool is the only write path, so the snapshot a session
 * reads is always the snapshot its log carries.
 */
export class PrismGuardrailsLedgerService extends Service {
  /** Services required before the ledger can activate. */
  static readonly inject = ['sessionProjections', 'tools'] as const

  private handle: ProjectionHandle<LedgerProjectionState> | undefined

  /**
   * @param ctx - plugin context carrying the projection registry and tool registry.
   */
  constructor(ctx: Context) {
    super(ctx, 'prismGuardrailsLedger')
  }

  async [Service.init](): Promise<void> {
    this.handle = await this.ctx.sessionProjections.register({
      key: 'prismRecoveryLedger',
      stateVersion: 1,
      stateSchema: ledgerStateSchema,
      init: () => null,
      apply: foldLedgerState,
    })

    const handle = this.handle
    this.ctx.effect(() => this.ctx.tools.register(defineTool({
      name: 'workflow_update',
      description: 'Replace the workflow recovery ledger with the COMPLETE current state: feature, phase, task, '
        + 'completed tasks, next action, constraints, verification results, blockers, active agents (handoff packets), '
        + 'and code-map references. Call it at every phase transition and task boundary; the previous snapshot is '
        + 'replaced, never accumulated.',
      parameters: {
        phase: {
          type: 'string',
          required: true,
          enum: [...WORKFLOW_PHASES],
          description: 'The active workflow phase: orient | grill | spec | workspace | implement | verify | review | finalize | finish.',
        },
        feature: { type: 'string', description: `The feature name, at most ${MAX_FEATURE_CHARS} characters.` },
        task: { type: 'string', description: `The current task id with a short label, at most ${MAX_SCALAR_CHARS} characters.` },
        completedTasks: {
          type: 'array',
          items: { type: 'string' },
          description: `Completed task ids, oldest first, at most ${MAX_TASK_ENTRIES} entries.`,
        },
        next: { type: 'string', description: `The next concrete action, at most ${MAX_SCALAR_CHARS} characters.` },
        constraints: {
          type: 'array',
          items: { type: 'string' },
          description: `Standing user constraints, at most ${MAX_LIST_ENTRIES} entries.`,
        },
        verification: {
          type: 'array',
          items: { type: 'string' },
          description: `Recent verification conclusions (command: result), at most ${MAX_LIST_ENTRIES} entries.`,
        },
        blockers: {
          type: 'array',
          items: { type: 'string' },
          description: `Current blockers, including failed commands and ruled-out paths, at most ${MAX_LIST_ENTRIES} entries.`,
        },
        agents: {
          type: 'array',
          items: { type: 'string' },
          description: `One handoff packet per active agent — task, status, changed files, verification, open items, `
            + `next action, map updates — at most ${MAX_LIST_ENTRIES} entries of ${MAX_AGENT_CHARS} characters.`,
        },
        maps: {
          type: 'array',
          items: { type: 'string' },
          description: `Code-map references (partition names), at most ${MAX_LIST_ENTRIES} entries.`,
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            phase: { type: 'string', required: true },
            replacedPrevious: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.replacedPrevious
            ? `Ledger updated: phase ${value.phase}, previous snapshot replaced.`
            : `Ledger updated: phase ${value.phase}, first snapshot recorded.`,
        }],
      },
      execute(args, exec) {
        if (!exec.agent) {
          // The ledger is per-agent-session state; a non-agent caller has no
          // owning session to write it to. Reject rather than silently no-op.
          throw new ToolContextUnavailableError('workflow_update requires an owning agent session')
        }
        const ledger = canonicalize(args)
        const previous = handle.stateOf(exec.agent.session)
        const replacedPrevious = commitLedgerMessage(exec.agent.session, ledger, previous?.nodeSeq ?? null)
        return Promise.resolve({ phase: ledger.phase, replacedPrevious })
      },
      presentCall: args => ({ card: 'generic', title: 'Update workflow ledger', kind: 'other', rawInput: args }),
    })), 'prismGuardrailsLedger.workflowUpdateTool')
  }

  /**
   * The current ledger snapshot for one session.
   * @param session - the session to read.
   * @returns the latest snapshot, `null` before the first `workflow_update` call.
   */
  snapshotOf(session: Session): LedgerProjectionState {
    return this.handle?.stateOf(session) ?? null
  }
}

export default PrismGuardrailsLedgerService

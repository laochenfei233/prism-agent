/**
 * Behavior suite for the workflow recovery ledger.
 *
 * The spec drives the REAL session store, projection registry, and tool
 * runtime, so the assertions are on what a session actually carries: the
 * committed snapshot messages, the projection state the compose section
 * reads, and the surface-shadowing behavior compaction produces.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import PrismGuardrailsLedgerService from '../src/ledger.ts'
import * as Ledger from '../src/ledger.ts'

/** Boot the registries the ledger contributes to and return one live agent. */
async function harness(): Promise<{ ctx: Context; agent: Agent; session: ReturnType<Context['sessions']['create']> }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  ctx.tools.setExecutor(new NativeToolExecutor(ctx))
  await ctx.plugin(PrismGuardrailsLedgerService)
  const session = ctx.sessions.create(SessionId('ledger-session'))
  const agent = {
    id: session.id,
    session,
    inject: () => undefined,
    options: { provider: 'mock', model: 'mock' },
  } as unknown as Agent
  return { ctx, agent, session }
}

/** Run one `workflow_update` call through the real tool runtime. */
async function update(
  ctx: Context,
  agent: Agent,
  args: Record<string, unknown>,
): Promise<{ isError: false; value: { phase: string; replacedPrevious: boolean } } | { isError: true }> {
  const result = await executeModelToolFixture(ctx, {
    callId: 'ledger-call',
    name: 'workflow_update',
    arguments: args,
    agent,
    signal: new AbortController().signal,
  })
  return result.isError === true ? { isError: true } : { isError: false, value: result.value as { phase: string; replacedPrevious: boolean } }
}

/** The committed ledger snapshot messages, in log order. */
function ledgerEvents(events: readonly SessionEvent[]): SessionEvent[] {
  return events.filter(event => event.type === 'user/message' && event.data.source.kind === 'prism-guardrails-ledger')
}

describe('ledger service', () => {
  it('starts empty before the first update', async () => {
    const { ctx, agent } = await harness()
    expect(ctx.get('prismGuardrailsLedger')!.snapshotOf(agent.session)).toBeNull()
  })

  it('serves the same snapshot to a second agent attached to the session', async () => {
    const { ctx, agent, session } = await harness()
    await update(ctx, agent, { phase: 'verify', feature: 'f', verification: ['vitest: pass'], blockers: ['bash: exit 1'] })
    const second = {
      id: session.id,
      session,
      inject: () => undefined,
      options: { provider: 'mock', model: 'mock' },
    } as unknown as Agent
    const ledger = ctx.get('prismGuardrailsLedger')!
    expect(ledger.snapshotOf(second.session)).toEqual(ledger.snapshotOf(agent.session))
    expect(ledger.snapshotOf(second.session)?.ledger.phase).toBe('verify')
  })

  it('commits the first snapshot as one appended message and folds it', async () => {
    const { ctx, agent } = await harness()
    const result = await update(ctx, agent, {
      phase: 'implement',
      feature: 'context-recovery-map',
      task: 'T3 ledger',
      completedTasks: ['T1', 'T2'],
      next: 'write the map plugin',
      constraints: ['no spec shortcuts'],
      verification: ['vitest: pass'],
      agents: ['agent-1: task T2, done, changed src/ledger.ts'],
      maps: ['core'],
    })
    expect(result).toEqual({ isError: false, value: { phase: 'implement', replacedPrevious: false } })

    const events = ledgerEvents(agent.session.snapshotEvents())
    expect(events).toHaveLength(1)
    expect(events[0]!.data.source.kind).toBe('prism-guardrails-ledger')
    expect(events[0]!.data.source.ledger.phase).toBe('implement')
    expect(events[0]!.surfaceOp).toBe('append')

    const state = ctx.get('prismGuardrailsLedger')!.snapshotOf(agent.session)
    expect(state?.ledger.phase).toBe('implement')
    expect(state?.nodeSeq).toBe(events[0]!.seq)
  })

  it('replaces the previous snapshot instead of accumulating history', async () => {
    const { ctx, agent } = await harness()
    await update(ctx, agent, { phase: 'implement', feature: 'f' })
    const second = await update(ctx, agent, { phase: 'verify', feature: 'f' })
    expect(second).toEqual({ isError: false, value: { phase: 'verify', replacedPrevious: true } })

    const events = ledgerEvents(agent.session.snapshotEvents())
    expect(events).toHaveLength(2)
    const firstSeq = events[0]!.seq
    expect(events[1]!.surfaceOp).toEqual({ op: 'replace', startSeq: firstSeq, endSeq: firstSeq })
    expect(events[1]!.sourceEventSeqs).toEqual([firstSeq])

    const state = ctx.get('prismGuardrailsLedger')!.snapshotOf(agent.session)
    expect(state?.ledger.phase).toBe('verify')
    expect(state?.nodeSeq).toBe(events[1]!.seq)
  })

  it('appends a fresh snapshot when compaction has shadowed the previous node', async () => {
    const { ctx, agent } = await harness()
    await update(ctx, agent, { phase: 'implement', feature: 'f' })
    const events = ledgerEvents(agent.session.snapshotEvents())
    const ledgerSeq = events[0]!.seq

    // What compaction does to the surface: another producer shadows the node.
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'compacted summary' }],
      source: { kind: 'user' },
    }), {
      surfaceOp: { op: 'replace', startSeq: ledgerSeq, endSeq: ledgerSeq },
      sourceEventSeqs: [ledgerSeq],
    })

    // The projection folds the committed log, so the state survives shadowing.
    expect(ctx.get('prismGuardrailsLedger')!.snapshotOf(agent.session)?.ledger.phase).toBe('implement')

    const next = await update(ctx, agent, { phase: 'verify', feature: 'f' })
    expect(next).toEqual({ isError: false, value: { phase: 'verify', replacedPrevious: false } })
    expect(ctx.get('prismGuardrailsLedger')!.snapshotOf(agent.session)?.ledger.phase).toBe('verify')
  })

  it('rejects an over-cap field without touching the log', async () => {
    const { ctx, agent } = await harness()
    const result = await update(ctx, agent, { phase: 'implement', task: 'x'.repeat(301) })
    expect(result.isError).toBe(true)
    expect(ledgerEvents(agent.session.snapshotEvents())).toHaveLength(0)
  })

  it('rejects an unknown phase by name', async () => {
    const { ctx, agent } = await harness()
    const result = await update(ctx, agent, { phase: 'turbo' })
    expect(result.isError).toBe(true)
    expect(ledgerEvents(agent.session.snapshotEvents())).toHaveLength(0)
  })
})

describe('ledger fold', () => {
  it('returns the same state reference for unrelated events', () => {
    const state: Ledger.LedgerProjectionState = {
      ledger: Ledger.canonicalize({ phase: 'orient' }),
      nodeSeq: 7,
    }
    const unrelated = { type: 'turn/start', seq: 8, time: 8, data: { turn: 1 } } as unknown as SessionEvent
    expect(Ledger.foldLedgerState(state, unrelated)).toBe(state)
    const message = { type: 'user/message', seq: 9, time: 9, data: createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }) } as unknown as SessionEvent
    expect(Ledger.foldLedgerState(state, message)).toBe(state)
  })
})

describe('ledger canonicalization', () => {
  it('trims, dedupes, and collapses blank entries', () => {
    const ledger = Ledger.canonicalize({
      phase: ' verify ',
      feature: '  f  ',
      completedTasks: ['T1', ' T1 ', '', 'T2'],
      constraints: [],
      agents: [' packet '],
    })
    expect(ledger.feature).toBe('f')
    expect(ledger.phase).toBe('verify')
    expect(ledger.completedTasks).toEqual(['T1', 'T2'])
    expect(ledger.constraints).toEqual([])
    expect(ledger.agents).toEqual(['packet'])
  })

  it('renders only the non-empty sections deterministically', () => {
    const text = Ledger.renderLedgerText(Ledger.canonicalize({ phase: 'orient' }))
    expect(text).toContain('phase: orient')
    expect(text).not.toContain('feature:')
    expect(text).not.toContain('constraints:')
    expect(text).toBe(Ledger.renderLedgerText(Ledger.canonicalize({ phase: 'orient' })))
  })
})

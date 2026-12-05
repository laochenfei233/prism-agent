/**
 * Curator scheduling behavior: the owned rows over a stub schedule service,
 * and the delivery-to-pass-to-frame path through the real pre-step waterfall.
 */

import { Context } from '@deepseek-ai/cordis'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { SessionId, type UserMessage } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import PrismCore from '../src/index.ts'
import { messageText } from '../src/passes.ts'
import { hostTimeZone, MEMORY_CURATOR_TITLE, type CuratorRowEntry, WIKI_CURATOR_TITLE } from '../src/schedule.ts'
import {
  createAgent,
  drivePreStep,
  mountStubs,
  scheduleChangeNotice,
  scheduleDelivery,
  StubMemoryService,
  StubScheduleService,
  StubWikiService,
} from './fixtures/curator.ts'

/**
 * Mount the command registry, the stubs, and the core service.
 * @param config - configuration overrides for the core service.
 * @returns the live context (owned by the caller) and the stub instances.
 */
async function mountCurator(config: Record<string, unknown> = {}): Promise<{
  readonly ctx: Context
  readonly schedule: StubScheduleService
  readonly memory: StubMemoryService
  readonly wiki: StubWikiService
}> {
  const ctx = new Context()
  await ctx.plugin(CommandRuntime)
  const stubs = mountStubs(ctx)
  await ctx.plugin(PrismCore, config)
  return { ctx, ...stubs }
}

/**
 * The appended frame of an enter decision.
 * @param messages - the decision's messages; the last one is the frame.
 * @returns the frame's model-visible text.
 */
function lastFrame(messages: readonly UserMessage[]): string {
  const frame = messages.at(-1)
  expect(frame).toBeDefined()
  return messageText(frame)
}

/**
 * One owned row as the schedule service would have stored it on an earlier run.
 * @param title - the ownership title.
 * @param sessionId - the reserved session id.
 * @returns the stored entry.
 */
function storedRow(title: string, sessionId: string): CuratorRowEntry {
  return {
    id: `curator-${title === MEMORY_CURATOR_TITLE ? 'memory' : 'wiki'}`,
    title,
    prompt: 'earlier brief',
    status: 'active',
    target: { kind: 'new_once', sessionId: SessionId(sessionId) },
  }
}

describe('the owned rows', () => {
  it('creates one row per present sibling with the daily timing and reserved sessions', async () => {
    const { ctx, schedule } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const entries = await schedule.catalog()
    expect(entries.map(entry => entry.title)).toEqual([MEMORY_CURATOR_TITLE, WIKI_CURATOR_TITLE])
    expect(entries[0]?.timing).toEqual({
      kind: 'daily',
      daily: { time: '03:00:00', time_zone: hostTimeZone() },
    })
    expect(entries.every(entry => entry.target?.kind === 'new_once')).toBe(true)
    expect(entries[0]?.prompt).toContain('Prism memory curator')
    expect(ctx.prismCore.curatorSessions().map(String)).toEqual(['curator-session-1', 'curator-session-2'])
  })

  it('keeps the rows on a second pass and never rewrites them', async () => {
    const { ctx, schedule } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const entry = (await schedule.catalog()).find(row => row.title === MEMORY_CURATOR_TITLE)
    expect(entry).toBeDefined()
    schedule.rows.set(entry?.id ?? '', { ...entry, prompt: 'operator edit' } as CuratorRowEntry)
    await ctx.prismCore.ensureCuratorRows()
    const catalog = await schedule.catalog()
    expect(catalog).toHaveLength(2)
    expect(catalog.find(row => row.title === MEMORY_CURATOR_TITLE)?.prompt).toBe('operator edit')
    expect(schedule.deletedIds).toEqual([])
  })

  it('deletes owned rows and forgets the sessions when the hour is unset', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    const { schedule } = mountStubs(ctx)
    // Leftovers from an earlier deployment that had the hour set.
    schedule.rows.set('curator-memory', storedRow(MEMORY_CURATOR_TITLE, 'curator-session-9'))
    schedule.rows.set('curator-wiki', storedRow(WIKI_CURATOR_TITLE, 'curator-session-8'))
    await ctx.plugin(PrismCore, {})
    await ctx.prismCore.ensureCuratorRows()
    expect([...schedule.deletedIds].sort()).toEqual(['curator-memory', 'curator-wiki'])
    expect(await schedule.catalog()).toEqual([])
    expect(ctx.prismCore.curatorSessions()).toEqual([])
  })

  it('creates no row for an absent sibling', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    const schedule = new StubScheduleService(ctx)
    new StubWikiService(ctx)
    await ctx.plugin(PrismCore, { curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const entries = await schedule.catalog()
    expect(entries.map(entry => entry.title)).toEqual([WIKI_CURATOR_TITLE])
    expect(ctx.prismCore.curatorSessions().map(String)).toEqual(['curator-session-1'])
  })

  it('keeps no row when the schedule service is absent', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    new StubMemoryService(ctx)
    await ctx.plugin(PrismCore, { curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    expect(ctx.prismCore.curatorSessions()).toEqual([])
  })
})

describe('the delivery trigger', () => {
  it('runs the memory pass once per delivery and appends one report frame', async () => {
    const { ctx, memory } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const agent = createAgent(String(ctx.prismCore.curatorSessions()[0]))
    const delivery = scheduleDelivery('Run the daily memory inspection.')
    const decision = await drivePreStep(ctx, agent, [delivery])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(2)
    expect(decision.messages.at(-1)?.source?.kind).toBe('prism-core')
    expect(decision.messages.at(-1)?.source).toHaveProperty('form', 'notice')
    const frameText = lastFrame(decision.messages)
    expect(frameText).toContain('Memory curator pass')
    expect(frameText).toContain('contradictions unresolved, needing an operator: 1')
    expect(frameText).toContain('records pending approval: 2 of 3')
    expect(frameText).toContain('live records 12 -> 10')
    expect(memory.dreamCalls).toEqual([true])
  })

  it('runs one pass per new delivery and none for an already-run message', async () => {
    const { ctx, memory } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const agent = createAgent(String(ctx.prismCore.curatorSessions()[0]))
    const first = scheduleDelivery('First delivery.')
    await drivePreStep(ctx, agent, [first])
    await drivePreStep(ctx, agent, [first])
    expect(memory.dreamCalls).toEqual([true])
    await drivePreStep(ctx, agent, [scheduleDelivery('Second delivery.')])
    expect(memory.dreamCalls).toEqual([true, true])
  })

  it('ignores the schedule service change notices and foreign sessions', async () => {
    const { ctx, memory } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const curator = createAgent(String(ctx.prismCore.curatorSessions()[0]))
    const noticeDecision = await drivePreStep(ctx, curator, [scheduleChangeNotice()])
    expect(noticeDecision.kind === 'enter' ? noticeDecision.messages : []).toHaveLength(1)
    expect(memory.dreamCalls).toEqual([])
    const stranger = createAgent('session-plain')
    const strangerDecision = await drivePreStep(ctx, stranger, [scheduleDelivery('Run it.')])
    expect(strangerDecision.kind === 'enter' ? strangerDecision.messages : []).toHaveLength(1)
    expect(memory.dreamCalls).toEqual([])
  })

  it('runs the wiki pass and dispatches the lint review only when auto-review is on', async () => {
    const on = await mountCurator({ curatorHour: 3, wikiCuratorAutoReview: true })
    await on.ctx.prismCore.ensureCuratorRows()
    const wikiAgent = createAgent(String(on.ctx.prismCore.curatorSessions()[1]))
    const decision = await drivePreStep(on.ctx, wikiAgent, [scheduleDelivery('Run the daily vault inspection.')])
    const frameText = decision.kind === 'enter' ? lastFrame(decision.messages) : ''
    expect(frameText).toContain('2 findings over 3 pages and 5 sources')
    expect(frameText).toContain('orphan ×1, stale ×1')
    expect(frameText).toContain('pending review candidates: 2 of 3')
    expect(frameText).toContain('- Older candidate')
    expect(frameText).toContain('lint review: dispatched to session wiki-review-1')
    expect(on.wiki.dispatches).toEqual(['wiki-review-1'])

    const off = await mountCurator({ curatorHour: 3 })
    await off.ctx.prismCore.ensureCuratorRows()
    const offAgent = createAgent(String(off.ctx.prismCore.curatorSessions()[1]))
    const offDecision = await drivePreStep(off.ctx, offAgent, [scheduleDelivery('Run the daily vault inspection.')])
    expect(offDecision.kind === 'enter' ? lastFrame(offDecision.messages) : '')
      .toContain('lint review: not dispatched (wikiCuratorAutoReview is off)')
  })

  it('names a failing pass in the frame and still enters the step', async () => {
    const { ctx, memory } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    memory.failure = new Error('store locked')
    const agent = createAgent(String(ctx.prismCore.curatorSessions()[0]))
    const decision = await drivePreStep(ctx, agent, [scheduleDelivery('Run it.')])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    const frameText = lastFrame(decision.messages)
    expect(frameText).toContain('The memory curator pass failed')
    expect(frameText).toContain('store locked')
    expect(decision.messages.at(-1)?.source).toHaveProperty('form', 'notice')
  })
})

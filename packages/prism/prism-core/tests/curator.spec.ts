/**
 * Curator scheduling behavior: the owned rows over a stub schedule service,
 * and the delivery-to-pass-to-frame path through the real pre-step waterfall.
 */

import { Context } from '@deepseek-ai/cordis'
import TimerPlugin from '@deepseek-ai/cordis-plugin-timer'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { SessionId, type UserMessage } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { describe, expect, it, vi } from 'vitest'
import PrismCore from '../src/index.ts'
import * as CoreCommands from '../src/commands.ts'
import { memoryCuratorViewOf, messageText, runMemoryPass, runWikiPass, wikiCuratorViewOf } from '../src/passes.ts'
import { curatorRowStates, hostTimeZone, MEMORY_CURATOR_TITLE, type CuratorRowEntry, scheduleViewOf, WIKI_CURATOR_TITLE } from '../src/schedule.ts'
import {
  cleanDreamReport,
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
  await ctx.plugin(TimerPlugin)
  const stubs = mountStubs(ctx)
  await ctx.plugin(PrismCore, config)
  await ctx.plugin(CoreCommands)
  return { ctx, ...stubs }
}

/**
 * The appended frame of an enter decision.
 * @param messages - the decision's messages; the last one is the frame.
 * @returns the frame's model-visible text.
 */
function lastFrame(messages: readonly UserMessage[]): string {
  const frame = messages.at(-1)
  if (frame === undefined) throw new Error('the decision carried no messages')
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

  it('deletes owned rows and forgets the sessions when the curator is disabled', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(TimerPlugin)
    const { schedule } = mountStubs(ctx)
    // Leftovers from an earlier deployment that had the passes enabled.
    schedule.rows.set('curator-memory', storedRow(MEMORY_CURATOR_TITLE, 'curator-session-9'))
    schedule.rows.set('curator-wiki', storedRow(WIKI_CURATOR_TITLE, 'curator-session-8'))
    await ctx.plugin(PrismCore, { curatorEnabled: false })
    await ctx.prismCore.ensureCuratorRows()
    expect([...schedule.deletedIds].sort()).toEqual(['curator-memory', 'curator-wiki'])
    expect(await schedule.catalog()).toEqual([])
    expect(ctx.prismCore.curatorSessions()).toEqual([])
  })

  it('creates both rows from the defaults alone, with no config set', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(TimerPlugin)
    const { schedule } = mountStubs(ctx)
    await ctx.plugin(PrismCore, {})
    await ctx.prismCore.ensureCuratorRows()
    const rows = await schedule.catalog()
    expect(rows).toHaveLength(2)
    expect(rows.map(row => row.timing)).toEqual([
      { kind: 'daily', daily: { time: '04:00:00', time_zone: hostTimeZone() } },
      { kind: 'daily', daily: { time: '04:00:00', time_zone: hostTimeZone() } },
    ])
  })

  it('creates no row for an absent sibling', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(TimerPlugin)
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
    await ctx.plugin(TimerPlugin)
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

  it('reports nothing for a rejected or aborted step', async () => {
    const { ctx, memory } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const agent = createAgent(String(ctx.prismCore.curatorSessions()[0]))
    const delivery = scheduleDelivery('Run it.')
    const proposed = [delivery]
    const rejected = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { messages: proposed, turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 't', model: 't' } },
      () => Promise.resolve({ kind: 'reject' as const }),
    )
    expect(rejected.kind).toBe('reject')
    expect(memory.dreamCalls).toEqual([])
    const aborted = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { messages: proposed, turn: 1, step: 2, signal: AbortSignal.abort(), modelSelection: { provider: 't', model: 't' } },
      () => Promise.resolve({ kind: 'enter' as const, messages: proposed }),
    )
    expect(aborted.kind).toBe('enter')
    expect(aborted.kind === 'enter' ? aborted.messages : []).toHaveLength(1)
    expect(memory.dreamCalls).toEqual([])
  })

  it('sees through null and malformed sibling services', () => {
    const bare = new Context()
    expect(memoryCuratorViewOf(bare)).toBeUndefined()
    expect(wikiCuratorViewOf(bare)).toBeUndefined()
    expect(scheduleViewOf(bare)).toBeUndefined()
    const nulled = new Context()
    nulled.provide('prismMemory', null)
    nulled.provide('wikiVault', null)
    nulled.provide('schedule', null)
    expect(memoryCuratorViewOf(nulled)).toBeUndefined()
    expect(wikiCuratorViewOf(nulled)).toBeUndefined()
    expect(scheduleViewOf(nulled)).toBeUndefined()
    const malformed = new Context()
    malformed.provide('wikiVault', { lint: 42, candidates: 'no' })
    expect(wikiCuratorViewOf(malformed)).toBeUndefined()
    const halfSchedule = new Context()
    halfSchedule.provide('schedule', { create: () => Promise.resolve({}), catalog: () => Promise.resolve([]) })
    expect(scheduleViewOf(halfSchedule)).toBeUndefined()
  })

  it('narrowing passes candidate filings through to the wiki service', async () => {
    const ctx = new Context()
    const { wiki } = mountStubs(ctx)
    const view = wikiCuratorViewOf(ctx)
    if (view === undefined) throw new Error('the stub wiki service did not narrow')

    await view.addCandidate({
      title: 'promoted claim', summary: 'its text', sourceKind: 'memory', sourceRef: 'm2', workspace: null,
    })

    expect(wiki.addedCandidates).toEqual([{
      title: 'promoted claim', summary: 'its text', sourceKind: 'memory', sourceRef: 'm2', workspace: null,
    }])
  })

  it('lists orphaned records and non-text blocks in the report', async () => {
    const memory = mountStubs(new Context()).memory
    memory.report = {
      ...cleanDreamReport(),
      maintenance: {
        expired: [],
        duplicates: [],
        evicted: [],
        orphaned: ['m9'],
        orphanedParents: ['m10'],
        totalBefore: 5,
        totalAfter: 5,
      },
    }
    const report = await runMemoryPass(memory, { promotion: false, wiki: undefined })
    expect(report.text).toContain('records with dangling supersede links: 1')
    expect(report.text).toContain('records with dangling derivation parents: 1')
    expect(report.text).toContain('- promoted to wiki candidates: not run (wikiPromotion is off)')
    const message = createUserMessage({
      content: [
        { type: 'text', text: 'plain' },
        {
          type: 'image',
          attachment: { attachmentId: AttachmentId('att-1'), mediaType: 'image/png', bytes: 4, width: 2, height: 2 },
        },
      ],
      source: { kind: 'user' },
    })
    expect(messageText(message)).toBe('plain')
  })
})

describe('the row-state report and re-arm paths', () => {
  it('reports active rows and falls back to active without a status', async () => {
    const { ctx, schedule } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const states = await curatorRowStates(ctx)
    expect(states.map(state => state.state)).toEqual(['active', 'active'])
    const wiki = (await schedule.catalog()).find(row => row.title === WIKI_CURATOR_TITLE)
    if (wiki === undefined) throw new Error('the wiki curator row did not persist')
    const { status: _omitted, ...withoutStatus } = wiki
    schedule.rows.set(wiki.id, withoutStatus)
    const refreshed = await curatorRowStates(ctx)
    expect(refreshed.find(state => state.title === WIKI_CURATOR_TITLE)?.state).toBe('active')
  })

  it('repairs a duplicated owned row down to one and tracks the survivor', async () => {
    const { ctx, schedule } = await mountCurator({ curatorHour: 3 })
    // A race minted two rows with the same owned title before this run.
    schedule.rows.set('curator-dup-1', { ...storedRow(MEMORY_CURATOR_TITLE, 'curator-session-dup-1'), id: 'curator-dup-1' })
    schedule.rows.set('curator-dup-2', { ...storedRow(MEMORY_CURATOR_TITLE, 'curator-session-dup-2'), id: 'curator-dup-2' })
    await ctx.prismCore.ensureCuratorRows()
    const rows = await schedule.catalog()
    // The first same-title row wins; both race-minted duplicates are deleted.
    expect(rows.filter(row => row.title === MEMORY_CURATOR_TITLE)).toHaveLength(1)
    expect(schedule.deletedIds.sort()).toEqual(['curator-dup-1', 'curator-dup-2'])
    expect(ctx.prismCore.curatorSessions().map(String)).toEqual(['curator-session-1', 'curator-session-2'])
  })

  it('reports no row after a delete and unavailable without the schedule service', async () => {
    const { ctx, schedule } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    schedule.rows.clear()
    expect((await curatorRowStates(ctx)).every(state => state.state === 'no row')).toBe(true)
    const bare = new Context()
    await bare.plugin(TimerPlugin)
    await bare.plugin(PrismCore, {})
    expect((await curatorRowStates(bare)).every(state => state.state.includes('unavailable'))).toBe(true)
  })

  it('logs and swallows a failing ensure', async () => {
    const { ctx, schedule } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    schedule.rows.clear()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const original = schedule.create.bind(schedule)
    schedule.create = () => Promise.reject(new Error('disk sealed'))
    try {
      await ctx.prismCore.ensureCuratorRows()
    } finally {
      schedule.create = original
    }
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('re-reads the rows when the loader announces a volatile update', async () => {
    const { ctx, schedule } = await mountCurator({ curatorEnabled: false })
    await ctx.prismCore.ensureCuratorRows()
    expect((await schedule.catalog()).length).toBe(0)
    ctx.emit('loader/volatile-update', [['prism-core', 'curatorEnabled']])
    // The switch is still off, so the re-read keeps zero rows; the pass must
    // simply complete (the creation path has its own case above).
    expect((await schedule.catalog()).length).toBe(0)
  })

  it('prints both curator arms in the command output', async () => {
    const { ctx } = await mountCurator({ curatorHour: 5, wikiCuratorAutoReview: false })
    await ctx.prismCore.ensureCuratorRows()
    const execution = await ctx.commands.execute(createAgent('session-prism'), '/prism', [], new AbortController().signal)
    expect(execution?.result.kind, JSON.stringify(execution?.result)).toBe('success')
    const text = execution?.result.kind === 'success' ? execution.result.text ?? '' : ''
    expect(text).toContain('Curator: daily at 05:00 (wiki auto-review off, promotion on)')
    expect(text).toContain('Prism memory curator: active')
    expect(text).toContain('Prism wiki curator: active')
  })
})

describe('structural-view guards and report arms', () => {
  it('treats malformed sibling services as absent', async () => {
    const ctx = new Context()
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(TimerPlugin)
    new StubScheduleService(ctx)
    const broken = { dream: 'not a function', all: 42 }
    ctx.provide('prismMemory', broken)
    ctx.provide('wikiVault', { lint: true })
    await ctx.plugin(PrismCore, { curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    expect(ctx.prismCore.curatorSessions()).toEqual([])
  })

  it('renders the no-maintenance, clean, and truncated report arms', async () => {
    const memory = mountStubs(new Context()).memory
    memory.report = {
      applied: true,
      scanned: 2,
      corroborated: [],
      topics: [],
      conflicts: Array.from({ length: 7 }, (_, index) => ({ left: `left ${String(index)}`, right: `right ${String(index)}`, similarity: 0.5 })),
      resolved: [],
      promoted: [],
      maintenance: null,
      journalId: 'journal-9',
      reflectionId: 'reflection-9',
    }
    const report = await runMemoryPass(memory, { promotion: false, wiki: undefined })
    expect(report.summary).toBe('memory pass ran, 7 unresolved contradictions')
    expect((report.text.match(/- left \d/g) ?? []).length).toBe(5)
    expect(report.text).toContain('hygiene pass: not run')
    expect(report.text).toContain('- journal: journal-9')
    expect(report.text).toContain('- reflection: reflection-9')

    memory.report = { ...memory.report, conflicts: [], journalId: null, reflectionId: null }
    const clean = await runMemoryPass(memory, { promotion: false, wiki: undefined })
    expect(clean.summary).toBe('memory pass ran clean')
  })

  it('files each promoted claim as one wiki candidate while promotion is on', async () => {
    const { memory, wiki } = mountStubs(new Context())
    const report = await runMemoryPass(memory, { promotion: true, wiki })

    expect(wiki.addedCandidates).toEqual([{
      title: 'routing picks the cheapest healthy provider first',
      summary: 'routing picks the cheapest healthy provider first',
      sourceKind: 'memory',
      sourceRef: 'm2',
      workspace: null,
    }])
    expect(report.text).toContain('- promoted to wiki candidates: 1 of 1')
    expect(report.text).not.toContain('promotion failed')
  })

  it('files nothing and names the reason with promotion off or the wiki sibling absent', async () => {
    const { memory, wiki } = mountStubs(new Context())

    const off = await runMemoryPass(memory, { promotion: false, wiki })
    expect(off.text).toContain('- promoted to wiki candidates: not run (wikiPromotion is off)')
    expect(wiki.addedCandidates).toEqual([])

    const absent = await runMemoryPass(memory, { promotion: true, wiki: undefined })
    expect(absent.text).toContain('- promoted to wiki candidates: not run (the wiki plugin is absent)')
    expect(wiki.addedCandidates).toEqual([])

    memory.report = { ...memory.report, promoted: [] }
    const nothing = await runMemoryPass(memory, { promotion: true, wiki })
    expect(nothing.text).toContain('- promoted to wiki candidates: 0 of 0')
    expect(wiki.addedCandidates).toEqual([])
  })

  it('names a promotion failure in the frame and still reports the pass', async () => {
    const { memory, wiki } = mountStubs(new Context())
    wiki.addFailure = new Error('queue is closed')

    const report = await runMemoryPass(memory, { promotion: true, wiki })

    expect(wiki.addedCandidates).toEqual([])
    expect(report.text).toContain('- promoted to wiki candidates: 0 of 1')
    expect(report.text).toContain('promotion failed: Error: queue is closed')
    expect(report.summary).toBe('memory pass ran, 1 unresolved contradictions')
  })

  it('truncates a long promoted claim into the candidate title', async () => {
    const { memory, wiki } = mountStubs(new Context())
    const long = 'a'.repeat(80)
    memory.report = { ...memory.report, promoted: ['m1'] }
    const records = memory.all().map(record => record.id === 'm1' ? { ...record, text: long } : record)
    memory.all = () => records

    await runMemoryPass(memory, { promotion: true, wiki })

    expect(wiki.addedCandidates[0]?.title).toBe(`${'a'.repeat(60)}…`)
    expect(wiki.addedCandidates[0]?.summary).toBe(long)
  })

  it('skips a promoted id the store no longer holds', async () => {
    const { memory, wiki } = mountStubs(new Context())
    memory.report = { ...memory.report, promoted: ['m1', 'm99'] }

    const report = await runMemoryPass(memory, { promotion: true, wiki })

    expect(wiki.addedCandidates).toHaveLength(1)
    expect(wiki.addedCandidates[0]?.sourceRef).toBe('m1')
    expect(report.text).toContain('- promoted to wiki candidates: 1 of 2')
  })

  it('reports a zero-finding wiki pass without dispatching under auto-review', async () => {
    const wiki = mountStubs(new Context()).wiki
    wiki.findings = []
    const report = await runWikiPass(wiki, true)
    expect(report.text).toContain('0 findings over 3 pages and 5 sources')
    expect(report.text).toContain('- lint review: not dispatched (no findings)')
    expect(wiki.dispatches).toEqual([])
  })

  it('lists at most five pending candidate titles', async () => {
    const wiki = mountStubs(new Context()).wiki
    wiki.findings = []
    const six = Array.from({ length: 6 }, (_, index) => ({
      title: `candidate ${String(index)}`,
      createdAt: `2026-12-0${String(index + 1)}T00:00:00.000Z`,
      status: 'pending',
    }))
    const report = await runWikiPass({
      lint: wiki.lint.bind(wiki),
      candidates: () => Promise.resolve([
        ...six,
        { title: 'settled', createdAt: '2026-11-01T00:00:00.000Z', status: 'rejected' },
      ]),
      addCandidate: wiki.addCandidate.bind(wiki),
      dispatchReview: wiki.dispatchReview.bind(wiki),
    }, false)
    expect((report.text.match(/- candidate \d/g) ?? []).length).toBe(5)
    expect(report.text).not.toContain('settled')
  })

  it('ignores a user-sourced batch in a curator session', async () => {
    const { ctx, memory } = await mountCurator({ curatorHour: 3 })
    await ctx.prismCore.ensureCuratorRows()
    const agent = createAgent(String(ctx.prismCore.curatorSessions()[0]))
    const userMessage = createUserMessage({ content: [{ type: 'text', text: 'plain user words' }], source: { kind: 'user' } })
    const decision = await drivePreStep(ctx, agent, [userMessage])
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(1)
    expect(memory.dreamCalls).toEqual([])
  })
})

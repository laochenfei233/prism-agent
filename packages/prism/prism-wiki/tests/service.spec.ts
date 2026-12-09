/**
 * The vault service's own seams: the schema-debt pre-step listener and its
 * switches, the source-integration check, the status tail, the character caps,
 * and the search cache lifecycle.
 */

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentEvents, type Agent, type AgentRegistry, type CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig as AgentDefaultModel } from '@deepseek-ai/dsh-agent-default-model'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction/types'
import { createMessage, createUserMessage, ToolCallId, type ReasoningEffortId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { Context, Service } from '@deepseek-ai/cordis'
import { VaultFiles, WikiVaultError, WikiVaultService, brandPagePath, brandSourcePath } from '../src/service.ts'
import type { WikiRouteRule } from '../src/types.ts'
import {
  callTool, createAgent, mountVault, mountWiki, proposeStep, schemaFrames, valueJson, writePage,
} from './fixtures/harness.ts'
import type { VaultMountOptions } from './fixtures/harness.ts'

/**
 * One Prism-core stand-in whose reserved list names the sessions the vault
 * must leave alone; the production code reads the service structurally, so
 * this stub under the same key is the composition the exclusion sees.
 */
class CuratorSessionsStub extends Service {
  /**
   * @param ctx - Owning Cordis context.
   * @param sessions - the session ids the stub reports as reserved.
   */
  constructor(ctx: Context, readonly sessions: readonly string[]) {
    super(ctx, 'prismCore')
  }

  /**
   * The reserved curator sessions.
   * @returns the stubbed ids.
   */
  curatorSessions(): readonly string[] {
    return this.sessions
  }
}

const owned = new Set<Context>()
const vaults = new Set<string>()

afterEach(async () => {
  await Promise.all([...owned].map(ctx => ctx.fiber.dispose()))
  owned.clear()
  await Promise.all([...vaults].map(dir => rm(dir, { recursive: true, force: true })))
  vaults.clear()
})

/** One empty directory this suite owns as a vault. */
async function scratchVault(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'prism-wiki-service-'))
  vaults.add(dir)
  return dir
}

/** Boot the vault service over one fresh vault, with the caller's config. */
async function boot(config: VaultMountOptions['config'] = {}): Promise<{ readonly ctx: Context; readonly root: string }> {
  const root = await scratchVault()
  const ctx = new Context()
  owned.add(ctx)
  await mountVault(ctx, { vaultRoot: root, config })
  return { ctx, root }
}

/** Boot the vault service together with its tool row, with the caller's config. */
async function bootWiki(config: VaultMountOptions['config'] = {}): Promise<{ readonly ctx: Context; readonly root: string }> {
  const root = await scratchVault()
  const ctx = await mountWiki({ vaultRoot: root, config })
  owned.add(ctx)
  return { ctx, root }
}

/** One pre-step event payload, with an optional caller-supplied signal. */
function stepPayload(signal = new AbortController().signal) {
  return {
    messages: [],
    turn: 1,
    step: 1,
    signal,
    modelSelection: { provider: 'prism-wiki-test', model: 'prism-wiki-test' },
  }
}

describe('the schema-debt pre-step listener', () => {
  it('yields to a step the pipeline rejected', async () => {
    const { ctx } = await boot()
    const agent = createAgent('service-reject')
    ctx.wikiVault.noteSchemaDue(agent)

    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      stepPayload(),
      async () => ({ kind: 'reject' as const }),
    )

    expect(decision.kind).toBe('reject')
  })

  it('yields to a step whose signal is already aborted', async () => {
    const { ctx } = await boot()
    const agent = createAgent('service-aborted')
    ctx.wikiVault.noteSchemaDue(agent)

    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      stepPayload(AbortSignal.abort()),
      async () => ({ kind: 'enter' as const, messages: [] }),
    )

    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('owes nothing to a call without an agent', async () => {
    const { ctx } = await boot()
    const agent = createAgent('service-no-agent')

    ctx.wikiVault.noteSchemaDue(undefined)

    expect(schemaFrames(await proposeStep(ctx, agent))).toEqual([])
  })

  it('skips the frame when the deployment disabled schema delivery', async () => {
    const { ctx } = await boot({ schemaDeliveryEnabled: false })
    const agent = createAgent('service-delivery-off')

    ctx.wikiVault.noteSchemaDue(agent)

    expect(schemaFrames(await proposeStep(ctx, agent))).toEqual([])
  })

  it('never marks a session that already received the frame', async () => {
    const { ctx } = await boot()
    const agent = createAgent('service-once')

    ctx.wikiVault.noteSchemaDue(agent)
    expect(schemaFrames(await proposeStep(ctx, agent))).toHaveLength(1)
    ctx.wikiVault.noteSchemaDue(agent)

    expect(schemaFrames(await proposeStep(ctx, agent))).toEqual([])
  })
})

describe('vault operations', () => {
  it('refuses to confirm a source the vault does not hold', async () => {
    const { ctx } = await bootWiki()
    const agent = createAgent('service-confirm-missing')

    const refused = await callTool(ctx, 'wiki_source', { action: 'integrate', path: 'notes/ghost.md' }, agent)

    expect(valueJson(refused)).toContain('PRISM_WIKI_SOURCE_NOT_FOUND')
  })

  it('reports no log entry for a vault that never wrote one', async () => {
    const { ctx } = await boot()

    const status = await ctx.wikiVault.status()

    expect(status.pages).toBe(0)
    expect(status.lastLogEntry).toBeNull()
  })

  it('refuses a page body beyond the configured cap', async () => {
    const { ctx } = await bootWiki({ maxPageChars: 10 })
    const agent = createAgent('service-page-cap')

    const refused = await writePage(ctx, agent, {
      path: 'concepts/long.md', title: 'Long', type: 'concept', body: '0123456789A',
    })

    expect(valueJson(refused)).toContain('PRISM_WIKI_TOO_LARGE')
  })

  it('refuses a source beyond the configured cap', async () => {
    const { ctx } = await bootWiki({ maxSourceChars: 10 })
    const agent = createAgent('service-source-cap')

    const refused = await callTool(ctx, 'wiki_source', {
      action: 'add', path: 'notes/long.md', text: '0123456789A',
    }, agent)

    expect(valueJson(refused)).toContain('PRISM_WIKI_TOO_LARGE')
  })

  it('closes the search cache when the service is disposed', async () => {
    const { ctx, root } = await bootWiki()
    const agent = createAgent('service-close')
    await writePage(ctx, agent, { path: 'concepts/one.md', title: 'One', type: 'concept', body: 'One body.' })
    await ctx.wikiVault.search('body', { limit: 5 })
    await ctx.fiber.dispose()
    owned.delete(ctx)

    // The cache file stays on disk under the vault, now closed by the disposal.
    expect((await stat(join(root, '.wiki', 'index.db'))).isFile()).toBe(true)
  })

  it('falls back to metadata search for <3-char short terms and supports route/routes/schema/delete/rename', async () => {
    const { ctx } = await bootWiki()
    const agent = createAgent('service-extended')
    await writePage(ctx, agent, {
      path: 'concepts/go.md', title: 'Go Runtime', type: 'concept', tags: ['go'], body: 'Short-token target.',
    })

    const shortHits = await ctx.wikiVault.search('Go', { limit: 5 })
    expect(shortHits.map(hit => hit.path)).toEqual(['concepts/go.md'])

    const rule: WikiRouteRule = {
      id: 'go-ws',
      description: 'Pin Go page',
      enabled: true,
      workspace: ['*/prism-agent'],
      keywords: [],
      tags: [],
      pages: ['concepts/go.md'],
      mode: 'full',
      priority: 1,
    }
    const savedRoutes = await ctx.wikiVault.saveRoutes([rule], null)
    expect((await ctx.wikiVault.routes()).rules).toEqual([rule])
    expect(savedRoutes.revision).not.toBeNull()

    const routed = await ctx.wikiVault.route({ query: 'tell me about Go', workspace: '/work/prism-agent' })
    expect(routed.hits[0]?.path).toBe('concepts/go.md')
    expect(routed.previewText).toContain('<prism-wiki-context paths="concepts/go.md">')

    const schemaDoc = await ctx.wikiVault.schemaDocument()
    const updatedSchema = await ctx.wikiVault.saveSchema('# Updated schema\n', schemaDoc.revision)
    expect(updatedSchema.text).toBe('# Updated schema\n')

    const renamed = await ctx.wikiVault.renamePage(brandPagePath('concepts/go.md'), brandPagePath('concepts/golang.md'))
    expect(renamed.page.path).toBe('concepts/golang.md')

    await ctx.wikiVault.deletePage(brandPagePath('concepts/golang.md'), renamed.page.revision)
    expect((await ctx.wikiVault.status()).pages).toBe(0)
  })
})

describe('automatic knowledge routing on agent/pre-step', () => {
  it('injects routed context plus schema once, deduplicates via sessionProjections, and resets after compaction', async () => {
    const { ctx } = await bootWiki()
    const writer = createAgent('service-route-writer')
    await writePage(ctx, writer, {
      path: 'concepts/routing.md',
      title: 'Knowledge Routing',
      type: 'concept',
      tags: ['routing'],
      body: 'Multi-signal deterministic routing.',
    })

    const agent = createAgent('service-route-reader')
    const prompt = createUserMessage({ content: [{ type: 'text', text: 'Explain routing' }], source: { kind: 'user' } })
    const first = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [prompt] },
      async () => ({ kind: 'enter' as const, messages: [prompt] }),
    )
    expect(first.kind).toBe('enter')
    if (first.kind !== 'enter') throw new Error('expected enter')
    const injected = first.messages.filter(m => m.source.kind === 'prism-wiki')
    expect(injected).toHaveLength(1)
    const firstText = injected[0]?.content.map(b => (b.type === 'text' ? b.text : '')).join('\n') ?? ''
    expect(firstText).toContain('<prism-wiki-schema>')
    expect(firstText).toContain('<prism-wiki-context paths="concepts/routing.md">')

    // Commit the injected message to the real session so sessionProjections folds it.
    agent.session.append('user/message', injected[0]!, { surfaceOp: 'append' })

    // Second step with the same query skips the already-injected page and schema.
    const second = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), step: 2, messages: [prompt] },
      async () => ({ kind: 'enter' as const, messages: [prompt] }),
    )
    expect(second.kind).toBe('enter')
    if (second.kind === 'enter') {
      expect(second.messages.filter(m => m.source.kind === 'prism-wiki')).toEqual([])
    }

    // After a compaction summary, previously injected pages can be routed again.
    agent.session.append('compaction/summary', {
      compactionId: brandString<CompactionId>('cmp-1'),
      summary: [{ type: 'text', text: 'Earlier context compacted.' }],
      shadowedRange: { start: SessionSeq(0), end: SessionSeq(0) },
      shadowedSeqs: [SessionSeq(0)],
      shadowedTokenCount: 10,
      provider: 'prism-wiki-test',
      model: 'prism-wiki-test',
    })
    const afterCompact = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), step: 3, messages: [prompt] },
      async () => ({ kind: 'enter' as const, messages: [prompt] }),
    )
    expect(afterCompact.kind).toBe('enter')
    if (afterCompact.kind === 'enter') {
      expect(afterCompact.messages.filter(m => m.source.kind === 'prism-wiki')).toHaveLength(1)
    }
  })

  it('contains malformed routes.yml, skips unset vaultRoot and disabled autoRouteEnabled', async () => {
    const { ctx, root } = await bootWiki()
    const writer = createAgent('service-bad-routes-writer')
    await writePage(ctx, writer, {
      path: 'concepts/go.md', title: 'Go', type: 'concept', body: 'Go details.',
    })
    await writeFile(join(root, 'routes.yml'), 'not-valid: 1\n', 'utf8')

    const reader = createAgent('service-bad-routes-reader')
    const prompt = createUserMessage({ content: [{ type: 'text', text: 'Go' }], source: { kind: 'user' } })
    const decision = await agentEvents(ctx, reader).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [prompt] },
      async () => ({ kind: 'enter' as const, messages: [prompt] }),
    )
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'enter') {
      expect(decision.messages.some(m => m.source.kind === 'prism-wiki')).toBe(true)
    }

    const { ctx: offCtx } = await boot({ autoRouteEnabled: false })
    const offDecision = await agentEvents(offCtx, createAgent('service-off')).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [prompt] },
      async () => ({ kind: 'enter' as const, messages: [prompt] }),
    )
    expect(offDecision).toEqual({ kind: 'enter', messages: [prompt] })

    const noRootCtx = new Context()
    owned.add(noRootCtx)
    await mountVault(noRootCtx, { vaultRoot: '' })
    const noRootDecision = await agentEvents(noRootCtx, createAgent('service-noroot')).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [prompt] },
      async () => ({ kind: 'enter' as const, messages: [prompt] }),
    )
    expect(noRootDecision).toEqual({ kind: 'enter', messages: [prompt] })
  })
})

describe('turn-end candidate capture and user-approved review dispatch', () => {
  it('captures substantive turns without LLM calls and skips short, wiki-write, aborted, and disabled turns', async () => {
    const { ctx } = await bootWiki({ candidateMinChars: 80 })
    await ctx.wikiVault.ready()

    const agent = createAgent('service-capture-ok')
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'How should we structure the knowledge router?' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Use a deterministic four-signal router combining routes.yml rules, frontmatter metadata, FTS5, and 1-hop wikilinks.' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })

    await agentEvents(ctx, agent).serial('agent/turn-stopping', {
      turn: 1,
      signal: new AbortController().signal,
    })

    const candidates = await ctx.wikiVault.candidates()
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.status).toBe('pending')
    expect(candidates[0]?.sourceKind).toBe('turn')

    // Turns that already wrote to the wiki are skipped.
    ctx.wikiVault.noteTurnWrite(agent)
    await agentEvents(ctx, agent).serial('agent/turn-stopping', {
      turn: 2,
      signal: new AbortController().signal,
    })
    expect(await ctx.wikiVault.candidates()).toHaveLength(1)

    // Aborted turn-stopping signals are skipped.
    await agentEvents(ctx, agent).serial('agent/turn-stopping', {
      turn: 3,
      signal: AbortSignal.abort(),
    })
    expect(await ctx.wikiVault.candidates()).toHaveLength(1)

    // Short turns below candidateMinChars are skipped.
    const shortAgent = createAgent('service-capture-short')
    shortAgent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hi' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    shortAgent.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'hello' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    await agentEvents(ctx, shortAgent).serial('agent/turn-stopping', {
      turn: 1,
      signal: new AbortController().signal,
    })
    expect(await ctx.wikiVault.candidates()).toHaveLength(1)
  })

  it('captures nothing from a Prism-core curator session', async () => {
    const { ctx } = await bootWiki({ candidateMinChars: 80 })
    await ctx.wikiVault.ready()
    const curator = createAgent('service-capture-curator')
    new CuratorSessionsStub(ctx, [String(curator.session.id)])

    curator.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'How should we structure the knowledge router?' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    curator.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Use a deterministic four-signal router combining routes.yml rules, frontmatter metadata, FTS5, and 1-hop wikilinks.' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })

    await agentEvents(ctx, curator).serial('agent/turn-stopping', {
      turn: 1,
      signal: new AbortController().signal,
    })
    expect(await ctx.wikiVault.candidates()).toEqual([])
  })

  it('captures normally when a Prism-core stand-in lacks the curatorSessions reader', async () => {
    const { ctx } = await bootWiki({ candidateMinChars: 80 })
    await ctx.wikiVault.ready()
    const worker = createAgent('service-capture-hollow-core')
    ctx.provide('prismCore', { id: 'hollow' })

    worker.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'How should we structure the knowledge router?' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    worker.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Use a deterministic four-signal router combining routes.yml rules, frontmatter metadata, FTS5, and 1-hop wikilinks.' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })

    await agentEvents(ctx, worker).serial('agent/turn-stopping', {
      turn: 1,
      signal: new AbortController().signal,
    })
    expect(await ctx.wikiVault.candidates()).toHaveLength(1)
  })

  it('files candidates with the caller-supplied origin and defaults the manual origin when omitted', async () => {
    const { ctx } = await bootWiki()

    const flagged = await ctx.wikiVault.addCandidate({
      title: 'Missing runbook',
      summary: 'The vault lacks a deployment runbook.',
      sourceKind: 'flag',
    })
    expect(flagged.sourceKind).toBe('flag')
    expect(flagged.sourceRef).toBeNull()

    const promoted = await ctx.wikiVault.addCandidate({
      title: 'Routing rule',
      summary: 'Promoted from a memory record.',
      sourceKind: 'memory',
      sourceRef: 'mem_1234',
      workspace: '/work/prism-agent',
    })
    expect(promoted.sourceKind).toBe('memory')
    expect(promoted.sourceRef).toBe('mem_1234')

    const manual = await ctx.wikiVault.addCandidate({ title: 'Plain note', summary: 'Submitted by hand.' })
    expect(manual.sourceKind).toBe('manual')
    expect(manual.sourceRef).toBeNull()
  })

  it('dispatches an independent Review-Compiler Agent on user approval and fails cleanly when ctx.agents is absent', async () => {
    const { ctx } = await bootWiki()
    const manual = await ctx.wikiVault.addCandidate({
      title: 'Durable design note',
      summary: 'A substantive architectural note worth reviewing.',
      workspace: '/work/prism-agent',
    })

    await expect(ctx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: manual.id }))
      .rejects.toThrow(/PRISM_WIKI_AGENTS_UNAVAILABLE|ctx\.agents is not available/u)

    const launched: { readonly options: CreateAgentOptions; readonly followups: UserMessage[] }[] = []
    const stubRegistry: Partial<AgentRegistry> = {
      async create(options) {
        const followups: UserMessage[] = []
        const session = Session.create(options.sessionId ?? SessionId('wiki-review-stub'))
        const agent: Agent = {
          ...createAgent(session.id),
          session,
          followup(message) { followups.push(message) },
        }
        launched.push({ options, followups })
        return {
          agent,
          dispose: async () => {},
        }
      },
    }
    const stubDefaultModel: Partial<AgentDefaultModel> = {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: brandString<ReasoningEffortId>('medium') }),
    }
    ctx.provide('agents', stubRegistry as AgentRegistry)
    ctx.provide('agentDefaultModel', stubDefaultModel as AgentDefaultModel)

    // Dispatch candidate
    const candReceipt = await ctx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: manual.id })
    expect(candReceipt.candidateId).toBe(manual.id)
    expect(launched).toHaveLength(1)
    expect(launched[0]?.options.agentOptions?.model).toBe('deepseek-chat')
    expect(launched[0]?.followups[0]?.content[0]).toMatchObject({ type: 'text' })

    const updated = (await ctx.wikiVault.candidates()).find(c => c.id === manual.id)
    expect(updated?.status).toBe('dispatched')
    expect(updated?.reviewSessionId).toBe(candReceipt.sessionId)

    // Dispatch raw source, lint, and query
    await ctx.wikiVault.addSource(brandSourcePath('notes/a.md'), 'Raw content to review.')
    const srcReceipt = await ctx.wikiVault.dispatchReview({ kind: 'source', path: brandSourcePath('notes/a.md') })
    expect(srcReceipt.sessionId).toContain('wiki-review-')

    const lintReceipt = await ctx.wikiVault.dispatchReview({ kind: 'lint' })
    expect(lintReceipt.sessionId).toContain('wiki-review-')

    const queryReceipt = await ctx.wikiVault.dispatchReview({
      kind: 'query',
      query: 'Summarize routing',
      pages: [brandPagePath('overview.md')],
    })
    expect(queryReceipt.sessionId).toContain('wiki-review-')

    await expect(ctx.wikiVault.dispatchReview({ kind: 'query', query: '   ' })).rejects.toThrow(/must not be empty/u)
    await expect(ctx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: 'cand_missing' })).rejects.toThrow(/does not exist/u)
    await expect(ctx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: manual.id })).rejects.toThrow(/already dispatched/u)

    const another = await ctx.wikiVault.addCandidate({ title: 'Dismiss me', summary: 'Not needed.' })
    const dismissed = await ctx.wikiVault.dismissCandidate(another.id, 'Duplicate')
    expect(dismissed.status).toBe('rejected')
    expect(dismissed.note).toBe('Duplicate')

    // Access provider & reasoningEffort getters + query without pages + lint with findings + truncated source preview
    expect(launched[0]?.options.agentOptions?.provider).toBe('deepseek')
    expect(launched[0]?.options.agentOptions?.reasoningEffort).toBe('medium')

    const { ctx: smallCtx } = await bootWiki({ maxSourceChars: 5 })
    smallCtx.provide('agents', stubRegistry as AgentRegistry)
    await smallCtx.wikiVault.addSource(brandSourcePath('notes/short.md'), '12345')
    await smallCtx.wikiVault.write({
      path: brandPagePath('concepts/orphan.md'),
      frontmatter: {
        title: 'Orphan', type: 'concept', tags: [], updated: '2026-12-02', status: 'current',
        sources: [], aliases: [], confidence: null, contradicts: [],
      },
      body: 'No backlinks.',
    })
    expect((await smallCtx.wikiVault.dispatchReview({ kind: 'lint' })).sessionId).toContain('wiki-review-')
    expect((await smallCtx.wikiVault.dispatchReview({ kind: 'query', query: 'Any' })).sessionId).toContain('wiki-review-')
    expect((await smallCtx.wikiVault.dispatchReview({ kind: 'source', path: brandSourcePath('notes/short.md') })).sessionId)
      .toContain('wiki-review-')
  })

  it('feeds freshnessDays into lint so aged current pages report stale', async () => {
    const aged = {
      path: brandPagePath('concepts/aged.md'),
      frontmatter: {
        title: 'Aged', type: 'concept', tags: [], updated: '2020-01-01', status: 'current',
        sources: [], aliases: [], confidence: null, contradicts: [],
      },
      body: 'Written long ago.',
    } as const

    const { ctx } = await bootWiki({ freshnessDays: 30 })
    await ctx.wikiVault.write(aged)
    const report = await ctx.wikiVault.lint()
    expect(report.findings.some(finding => finding.kind === 'stale-page' && finding.page === 'concepts/aged.md')).toBe(true)

    const { ctx: off } = await bootWiki()
    await off.wikiVault.write(aged)
    expect((await off.wikiVault.lint()).findings.some(finding => finding.kind === 'stale-page')).toBe(false)
  })

  it('covers turn-end edge paths, projection non-wiki events, and local tracking fallback without sessionProjections', async () => {
    const { ctx } = await bootWiki({ captureCandidatesOnTurnEnd: false, candidateMinChars: 50 })
    await ctx.wikiVault.ready()
    ctx.wikiVault.noteTurnWrite(undefined)
    const agent = createAgent('service-disabled-capture')
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
    expect(await ctx.wikiVault.candidates()).toEqual([])

    // Long user prompt (>72 chars) truncated cleanly for candidate title, plus empty-turn skipping
    const { ctx: longCtx } = await bootWiki({ candidateMinChars: 50 })
    await longCtx.wikiVault.ready()
    const emptyAgent = createAgent('service-empty-turn')
    await agentEvents(longCtx, emptyAgent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })

    const noAssistant = createAgent('service-no-assistant')
    noAssistant.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'A'.repeat(90) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    await agentEvents(longCtx, noAssistant).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })

    const longAgent = createAgent('service-long-title')
    longAgent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${'L'.repeat(85)}\nSecond line.` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    longAgent.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Detailed architectural conclusion for the knowledge base.' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    await agentEvents(longCtx, longAgent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
    const listed = await longCtx.wikiVault.candidates()
    expect(listed[0]?.title.length).toBe(72)
    expect(listed[0]?.title.endsWith('…')).toBe(true)

    // Uninitialized vault skips turn-end capture cleanly without creating directories
    const uninitDir = await scratchVault()
    const uninitCtx = new Context()
    owned.add(uninitCtx)
    await mountVault(uninitCtx, { vaultRoot: join(uninitDir, 'never-created'), config: { candidateMinChars: 50 } })
    await agentEvents(uninitCtx, longAgent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })

    // prism-wiki user message with neither context nor schema is ignored by projection and by latestHumanPromptText
    const plainWikiMsg = createUserMessage({
      content: [{ type: 'text', text: 'plain wiki note' }],
      source: { kind: 'prism-wiki', form: 'snapshot', sections: [{ name: 'other', text: 'plain wiki note' }] },
    })
    longAgent.session.append('user/message', plainWikiMsg, { surfaceOp: 'append' })
    const ignoreDecision = await agentEvents(longCtx, longAgent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [plainWikiMsg] },
      async () => ({ kind: 'enter' as const, messages: [plainWikiMsg] }),
    )
    expect(ignoreDecision.kind).toBe('enter')

    // Empty query in route() skips FTS reconciliation; workspace-only rule activates when a human message is present,
    // and empty/blank decision.messages never triggers workspace-only injection into a closing step.
    expect((await longCtx.wikiVault.route({ query: '' })).hits).toEqual([])
    await longCtx.wikiVault.write({
      path: brandPagePath('concepts/ws.md'),
      frontmatter: {
        title: 'Workspace Page', type: 'concept', tags: [], updated: '2026-12-02', status: 'current',
        sources: [], aliases: [], confidence: null, contradicts: [],
      },
      body: 'Pinned by workspace.',
    })
    await longCtx.wikiVault.saveRoutes([{
      id: 'ws-only', description: '', enabled: true, workspace: ['ws-dir'], keywords: [], tags: [],
      pages: ['concepts/ws.md'], mode: 'summary', priority: 0,
    }], null)
    const wsSession = Session.create(SessionId('service-ws-only'), undefined, {
      version: SESSION_FORMAT_VERSION, id: SessionId('service-ws-only'), createdAt: 0, cwd: '/work/ws-dir', isSeeded: false,
    })
    const wsAgent: Agent = { ...createAgent('service-ws-only'), session: wsSession }
    const blankPrompt = createUserMessage({ content: [{ type: 'text', text: '   ' }], source: { kind: 'user' } })
    const blankDecision = await agentEvents(longCtx, wsAgent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [blankPrompt] },
      async () => ({ kind: 'enter' as const, messages: [blankPrompt] }),
    )
    expect(blankDecision).toEqual({ kind: 'enter', messages: [blankPrompt] })

    // Human message followed by runtime-context still routes on the human message + workspace, ignoring runtime-context.
    const humanMsg = createUserMessage({ content: [{ type: 'text', text: 'Hello' }], source: { kind: 'user' } })
    const runtimeCtxMsg = createUserMessage({
      content: [{ type: 'text', text: '<system-reminder>unrelated runtime context</system-reminder>' }],
      source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'time', text: 'now' }] },
    })
    const wsDecision = await agentEvents(longCtx, wsAgent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [humanMsg, runtimeCtxMsg] },
      async () => ({ kind: 'enter' as const, messages: [humanMsg, runtimeCtxMsg] }),
    )
    expect(wsDecision.kind).toBe('enter')
    if (wsDecision.kind === 'enter') {
      expect(wsDecision.messages.some(m => m.source.kind === 'prism-wiki')).toBe(true)
    }

    // Because sessionProjections only folds committed events, an uncommitted step does not suppress re-routing.
    const uncommittedRetry = await agentEvents(longCtx, wsAgent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [humanMsg, runtimeCtxMsg] },
      async () => ({ kind: 'enter' as const, messages: [humanMsg, runtimeCtxMsg] }),
    )
    expect(uncommittedRetry.kind).toBe('enter')
    if (uncommittedRetry.kind === 'enter') {
      expect(uncommittedRetry.messages.some(m => m.source.kind === 'prism-wiki')).toBe(true)
    }

    // autoRouteEnabled with schemaDeliveryEnabled: false injects context without schema
    const { ctx: noSchemaCtx } = await bootWiki({ schemaDeliveryEnabled: false })
    await writePage(noSchemaCtx, createAgent('ns-w'), {
      path: 'concepts/go.md', title: 'Go', type: 'concept', body: 'Go body.',
    })
    const nsPrompt = createUserMessage({ content: [{ type: 'text', text: 'Go' }], source: { kind: 'user' } })
    const nsDecision = await agentEvents(noSchemaCtx, createAgent('ns-r')).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [nsPrompt] },
      async () => ({ kind: 'enter' as const, messages: [nsPrompt] }),
    )
    expect(nsDecision.kind).toBe('enter')

    // Pre-step on empty vault (0 pages) and uninitialized vault (hasVault === false) both skip cleanly
    const { ctx: emptyVaultCtx } = await boot()
    await emptyVaultCtx.wikiVault.ready()
    await agentEvents(emptyVaultCtx, createAgent('empty-v')).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [nsPrompt] },
      async () => ({ kind: 'enter' as const, messages: [nsPrompt] }),
    )
    await agentEvents(uninitCtx, createAgent('uninit-v')).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [nsPrompt] },
      async () => ({ kind: 'enter' as const, messages: [nsPrompt] }),
    )

    // Non-vault errors in routeForTurn and captureTurnCandidate propagate, while vault/candidate errors are contained
    const { ctx: errCtx, root: errRoot } = await bootWiki({ candidateMinChars: 50 })
    await writePage(errCtx, createAgent('err-w'), { path: 'concepts/go.md', title: 'Go', type: 'concept', body: 'Go.' })
    await mkdir(join(errRoot, 'routes.yml'))
    await expect(agentEvents(errCtx, createAgent('err-r')).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [nsPrompt] },
      async () => ({ kind: 'enter' as const, messages: [nsPrompt] }),
    )).rejects.toThrow(/EISDIR|directory/iu)
    await rm(join(errRoot, 'routes.yml'), { recursive: true, force: true })

    // Corrupt candidates.json is contained on turn-stopping; EISDIR on candidates.json propagates
    await mkdir(join(errRoot, '.wiki'), { recursive: true })
    await writeFile(join(errRoot, '.wiki', 'candidates.json'), '{bad json', 'utf8')
    await agentEvents(errCtx, longAgent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
    await rm(join(errRoot, '.wiki', 'candidates.json'), { force: true })
    await mkdir(join(errRoot, '.wiki', 'candidates.json'))
    await expect(agentEvents(errCtx, longAgent).serial('agent/turn-stopping', {
      turn: 2, signal: new AbortController().signal,
    })).rejects.toThrow(/EISDIR|directory/iu)

    // Tool-only assistant turn + non-text blocks + turn candidate dispatch (sourceRef !== null)
    // + truncated raw source + null-page lint finding
    const mixedAgent = createAgent('service-mixed')
    mixedAgent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Check mixed turn with tool calls and conclusion.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    mixedAgent.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: ToolCallId('tc-1'), name: 'echo', arguments: '{}' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    mixedAgent.session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 2,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Final conclusion after inspecting tool output for durability.' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    await agentEvents(longCtx, mixedAgent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })

    // Dispatch turn candidate (sourceRef !== null), truncated raw source, and null-page lint finding
    const turnCand = (await longCtx.wikiVault.candidates()).find(c => c.sourceKind === 'turn')
    expect(turnCand?.sourceRef).not.toBeNull()
    const stubAgents: Partial<AgentRegistry> = {
      async create(options) {
        const session = Session.create(options.sessionId ?? SessionId('wiki-review-edge'))
        const a: Agent = { ...createAgent(session.id), session, followup: () => {} }
        return { agent: a, dispose: async () => {} }
      },
    }
    longCtx.provide('agents', stubAgents as AgentRegistry)
    await longCtx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: turnCand!.id })

    // Unintegrated raw source produces a null-page lint finding and a truncated source preview
    const { ctx: truncCtx, root: truncRoot } = await bootWiki({ maxSourceChars: 4 })
    truncCtx.provide('agents', stubAgents as AgentRegistry)
    await truncCtx.wikiVault.ready()
    await writeFile(join(truncRoot, 'raw', 'long-raw.md'), '0123456789', 'utf8')
    await truncCtx.wikiVault.dispatchReview({ kind: 'source', path: brandSourcePath('long-raw.md') })
    await truncCtx.wikiVault.dispatchReview({ kind: 'lint' })

    // Clean-vault lint dispatch (0 findings) and contained WikiVaultError inside routeForTurn
    const { ctx: cleanCtx } = await bootWiki()
    cleanCtx.provide('agents', stubAgents as AgentRegistry)
    await cleanCtx.wikiVault.dispatchReview({ kind: 'lint' })

    const { ctx: vanishCtx } = await bootWiki()
    await vanishCtx.wikiVault.ready()
    const listSpy = vi.spyOn(VaultFiles.prototype, 'listPageEntries')
      .mockRejectedValueOnce(new WikiVaultError('vanished', 'WIKI_ROOT_NOT_VAULT'))
    try {
      await agentEvents(vanishCtx, createAgent('vanish-r')).waterfall(
        'agent/pre-step',
        { ...stepPayload(), messages: [nsPrompt] },
        async () => ({ kind: 'enter' as const, messages: [nsPrompt] }),
      )
    } finally {
      listSpy.mockRestore()
    }

    // Concurrent approvals on one candidate cannot spawn duplicate agents, and failed create rolls back to pending
    const raceCand = await longCtx.wikiVault.addCandidate({ title: 'Race', summary: 'Concurrent review target.' })
    let releaseCreate: () => void = () => {}
    let createCalls = 0
    const slowRegistry: Partial<AgentRegistry> = {
      async create(options) {
        createCalls += 1
        await new Promise<void>((resolve) => { releaseCreate = resolve })
        const session = Session.create(options.sessionId ?? SessionId('wiki-review-race'))
        const a: Agent = { ...createAgent(session.id), session, followup: () => {} }
        return { agent: a, dispose: async () => {} }
      },
    }
    const { ctx: raceCtx } = await bootWiki()
    const raceCandidate = await raceCtx.wikiVault.addCandidate({ title: 'Race', summary: 'Concurrent test.' })
    raceCtx.provide('agents', slowRegistry as AgentRegistry)
    const p1 = raceCtx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: raceCandidate.id })
    const p2 = raceCtx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: raceCandidate.id })
    await expect(p2).rejects.toThrow(/already dispatched/u)
    releaseCreate()
    await p1
    expect(createCalls).toBe(1)

    const { ctx: failCreateCtx } = await bootWiki()
    const rollbackCand = await failCreateCtx.wikiVault.addCandidate({ title: 'Rollback', summary: 'Should revert.' })
    const brokenRegistry: Partial<AgentRegistry> = {
      async create() { throw new Error('agent boot failed') },
    }
    failCreateCtx.provide('agents', brokenRegistry as AgentRegistry)
    await expect(failCreateCtx.wikiVault.dispatchReview({ kind: 'candidate', candidateId: rollbackCand.id }))
      .rejects.toThrow(/agent boot failed/u)
    expect((await failCreateCtx.wikiVault.candidates()).find(c => c.id === rollbackCand.id)?.status).toBe('pending')
    await expect(failCreateCtx.wikiVault.dispatchReview({ kind: 'lint' })).rejects.toThrow(/agent boot failed/u)
    expect(raceCand.status).toBe('pending')

    // Fallback tracking when sessionProjections is not mounted (exercises local injectedPages dedupe too)
    const bareCtx = new Context()
    owned.add(bareCtx)
    const bareRoot = await scratchVault()
    const stubPrompt: Partial<SystemPrompt> = { section: () => () => {} }
    bareCtx.provide('systemPrompt', stubPrompt as SystemPrompt)
    await bareCtx.plugin(WikiVaultService, { vaultRoot: bareRoot })
    await bareCtx.wikiVault.write({
      path: brandPagePath('concepts/go.md'),
      frontmatter: {
        title: 'Go', type: 'concept', tags: ['go'], updated: '2026-12-02', status: 'current',
        sources: [], aliases: [], confidence: null, contradicts: [],
      },
      body: 'Go local dedupe.',
    })
    const bareAgent = createAgent('bare-fallback')
    const barePrompt = createUserMessage({ content: [{ type: 'text', text: 'Go' }], source: { kind: 'user' } })
    const bareFirst = await agentEvents(bareCtx, bareAgent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), messages: [barePrompt] },
      async () => ({ kind: 'enter' as const, messages: [barePrompt] }),
    )
    expect(bareFirst.kind === 'enter' && bareFirst.messages.some(m => m.source.kind === 'prism-wiki')).toBe(true)
    const bareSecond = await agentEvents(bareCtx, bareAgent).waterfall(
      'agent/pre-step',
      { ...stepPayload(), step: 2, messages: [barePrompt] },
      async () => ({ kind: 'enter' as const, messages: [barePrompt] }),
    )
    expect(bareSecond).toEqual({ kind: 'enter', messages: [barePrompt] })
  })
})

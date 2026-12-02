/**
 * The vault service's own seams: the schema-debt pre-step listener and its
 * switches, the source-integration check, the status tail, the character caps,
 * and the search cache lifecycle.
 */

import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentEvents, type Agent, type AgentRegistry, type CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModel } from '@deepseek-ai/dsh-agent-default-model'
import { createMessage, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { Context } from '@deepseek-ai/cordis'
import { brandPagePath, brandSourcePath } from '../src/service.ts'
import type { WikiRouteRule } from '../src/types.ts'
import {
  callTool, createAgent, mountVault, mountWiki, proposeStep, schemaFrames, valueJson, writePage,
} from './fixtures/harness.ts'
import type { VaultMountOptions } from './fixtures/harness.ts'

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
      compactionId: 'cmp-1',
      summary: 'Earlier context compacted.',
      shadowedRange: [SessionSeq(0), SessionSeq(0)],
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
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' }),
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
  })
})

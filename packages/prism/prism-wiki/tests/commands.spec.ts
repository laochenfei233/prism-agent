/**
 * The `/wiki` operator command, driven through the real command registry.
 *
 * These cases assert what a person sees after typing the command: vault
 * counts, the health report, the schema the vault owns, the log, and one page
 * with its relations. The command is a registry contribution too, so its
 * removal on disposal is asserted alongside its results.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@deepseek-ai/dsh-session'
import { Context } from '@deepseek-ai/cordis'
import { brandSourcePath } from '../src/service.ts'
import {
  callTool,
  commandText,
  createAgent,
  mountVault,
  mountWiki,
  runCommand,
  valueJson,
  writePage,
} from './fixtures/harness.ts'
import * as WikiCommands from '../src/commands.ts'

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
  const dir = await mkdtemp(join(tmpdir(), 'prism-wiki-commands-'))
  vaults.add(dir)
  return dir
}

/** Boot the plugin's real registries over one fresh vault. */
async function boot(options: { readonly autoRouteMaxChars?: number } = {}): Promise<{ readonly ctx: Context; readonly root: string }> {
  const root = await scratchVault()
  const ctx = await mountWiki({
    vaultRoot: root,
    ...(options.autoRouteMaxChars === undefined ? {} : { autoRouteMaxChars: options.autoRouteMaxChars }),
  })
  owned.add(ctx)
  return { ctx, root }
}

/** Store one page and register one uncited source, so counts and findings are non-trivial. */
async function seed(ctx: Context, agent: Agent): Promise<void> {
  await writePage(ctx, agent, { path: 'concepts/one.md', title: 'One', type: 'concept', body: 'One body.' })
  await callTool(ctx, 'wiki_source', { action: 'add', path: 'notes/note.md', text: 'A note.' }, agent)
}

describe('the /wiki command', () => {
  it('reports the vault counts for status, and the same for an empty argument', async () => {
    const { ctx, root } = await boot()
    const agent = createAgent('commands-status')
    await seed(ctx, agent)

    const status = await runCommand(ctx, agent, '/wiki status')

    expect(status.kind).toBe('success')
    const text = commandText(status)
    expect(text).toContain(`vault: ${root}`)
    expect(text).toContain('pages: 1')
    expect(text).toContain('sources: 1 (1 not yet cited by any page)')
    expect(text).toMatch(/newest log entry: ## \[\d{4}-\d{2}-\d{2}\] write \| concepts\/one\.md One/u)
    // No subcommand is the status report, so `/wiki` and `/wiki status` agree.
    expect(await runCommand(ctx, agent, '/wiki')).toEqual(status)
  })

  it('reports the health pass for lint', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-lint')
    await seed(ctx, agent)

    const lint = await runCommand(ctx, agent, '/wiki lint')

    expect(lint.kind).toBe('success')
    const text = commandText(lint)
    expect(text).toMatch(/^1 page\(s\), 1 source\(s\), 2 finding\(s\)/u)
    expect(text).toContain('orphan-page concepts/one.md')
    expect(text).toContain('unintegrated-source')
  })

  it('rebuilds the search cache for reindex', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-reindex')
    await seed(ctx, agent)

    const reindex = await runCommand(ctx, agent, '/wiki reindex')

    expect(reindex).toEqual({ kind: 'success', text: 'Search cache discarded and rebuilt from the page files.' })
    // The rebuilt cache still answers, so the command left a usable index.
    expect(valueJson(await callTool(ctx, 'wiki_search', { query: 'body' }, agent))).toContain('concepts/one.md')
  })

  it('returns the vault\'s own AGENTS.md for schema', async () => {
    const root = await scratchVault()
    await writeFile(join(root, 'AGENTS.md'), '# House rules\n\nKeep pages short.\n', 'utf8')
    const ctx = await mountWiki({ vaultRoot: root })
    owned.add(ctx)
    const agent = createAgent('commands-schema')

    const schema = await runCommand(ctx, agent, '/wiki schema')

    expect(schema.kind).toBe('success')
    expect(commandText(schema)).toContain('Keep pages short.')
  })

  it('lists the newest log headings for log', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-log')
    await seed(ctx, agent)

    const log = await runCommand(ctx, agent, '/wiki log')

    expect(log.kind).toBe('success')
    const text = commandText(log)
    expect(text).toContain('Newest first:')
    expect(text).toMatch(/## \[\d{4}-\d{2}-\d{2}\] write \| concepts\/one\.md One/u)
  })

  it('opens one page with its relations for open', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-open')
    await seed(ctx, agent)

    const open = await runCommand(ctx, agent, '/wiki open concepts/one.md')

    expect(open.kind).toBe('success')
    const text = commandText(open)
    expect(text).toContain('concepts/one.md — One')
    expect(text).toMatch(/concept · current · updated \d{4}-\d{2}-\d{2} · confidence unstated/u)
    expect(text).toContain('One body.')
  })

  it('refuses open without a page and names the usage', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-open-missing')

    const open = await runCommand(ctx, agent, '/wiki open')

    expect(open.kind).toBe('error')
    expect(commandText(open)).toContain('Usage: /wiki <subcommand>')
  })

  it('names the usage for an unknown subcommand', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-unknown')

    const unknown = await runCommand(ctx, agent, '/wiki nonsense')

    expect(unknown.kind).toBe('error')
    const text = commandText(unknown)
    expect(text).toContain('unknown subcommand: nonsense')
    expect(text).toContain('Usage: /wiki <subcommand>')
  })

  it('removes the command when the contributing fiber is disposed', async () => {
    const ctx = new Context()
    owned.add(ctx)
    await mountVault(ctx, { vaultRoot: await scratchVault() })
    const fiber = await ctx.plugin(WikiCommands)
    const agent = createAgent('commands-hmr')
    expect(ctx.commands.list(agent).map(command => command.name)).toEqual(['wiki'])

    await fiber.dispose()

    expect(ctx.commands.list(agent)).toEqual([])
  })
})

describe('the /wiki command on an empty vault', () => {
  it('reports zero counts with no log entry, a clean bill, and an empty log', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-empty')

    const status = commandText(await runCommand(ctx, agent, '/wiki status'))
    expect(status).toContain('pages: 0')
    expect(status).toContain('newest log entry: none')

    const lint = commandText(await runCommand(ctx, agent, '/wiki lint'))
    expect(lint).toContain('the vault is clean.')

    const log = commandText(await runCommand(ctx, agent, '/wiki log'))
    expect(log).toContain('The log is empty')
  })
})

describe('the /wiki log count', () => {
  it('lists the requested number of entries, newest first', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-log-count')
    for (const name of ['one', 'two', 'three']) {
      await writePage(ctx, agent, { path: `concepts/${name}.md`, title: name, type: 'concept', body: 'Body.' })
    }

    const text = commandText(await runCommand(ctx, agent, '/wiki log 2'))

    expect(text.match(/^  ## \[/gmu)).toHaveLength(2)
    expect(text).toContain('three')
  })

  it.each(['notanumber', '0', '-3'])('falls back to the default count for %s', async (count) => {
    const { ctx } = await boot()
    const agent = createAgent(`commands-log-fallback-${count}`)
    for (const name of ['one', 'two', 'three']) {
      await writePage(ctx, agent, { path: `concepts/${name}.md`, title: name, type: 'concept', body: 'Body.' })
    }

    const text = commandText(await runCommand(ctx, agent, `/wiki log ${count}`))

    expect(text.match(/^  ## \[/gmu)).toHaveLength(3)
  })
})

describe('the /wiki open report', () => {
  it('lists every relation the page carries', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-open-rich')
    await callTool(ctx, 'wiki_source', { action: 'add', path: 'notes/note.md', text: 'A note.' }, agent)
    await callTool(ctx, 'wiki_write', {
      path: 'concepts/rich.md',
      title: 'Rich',
      type: 'concept',
      body: 'See [[Beta]].',
      tags: ['one', 'two'],
      aliases: ['Rich Page'],
      sources: ['notes/note.md'],
      contradicts: ['concepts/beta.md'],
      confidence: 0.5,
    }, agent)
    await writePage(ctx, agent, { path: 'concepts/beta.md', title: 'Beta', type: 'concept', body: 'See [[Rich Page]].' })

    const text = commandText(await runCommand(ctx, agent, '/wiki open concepts/rich.md'))

    expect(text).toContain('concepts/rich.md — Rich')
    expect(text).toContain('confidence 0.5')
    expect(text).toContain('tags: one, two')
    expect(text).toContain('aliases: Rich Page')
    expect(text).toContain('cites: notes/note.md')
    expect(text).toContain('contradicts: concepts/beta.md')
    expect(text).toContain('links to: concepts/beta.md')
    expect(text).toContain('linked from: concepts/beta.md')
  })

  it('reports a vault refusal as the command error', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-open-ghost')

    const refused = await runCommand(ctx, agent, '/wiki open concepts/ghost.md')

    expect(refused.kind).toBe('error')
    expect(commandText(refused)).toContain('WIKI_PAGE_NOT_FOUND')
  })

  it('propagates a failure the vault does not classify', async () => {
    const { ctx, root } = await boot()
    const agent = createAgent('commands-open-broken')
    await ctx.wikiVault.ready()
    await mkdir(join(root, 'wiki', 'concepts', 'solid.md'))

    await expect(runCommand(ctx, agent, '/wiki open concepts/solid.md')).rejects.toThrow(/EISDIR|directory/iu)
  })

  it('runs /wiki route, candidates, review, delete, and rename subcommands', async () => {
    const { ctx } = await boot()
    const agent = createAgent('commands-new')
    await writePage(ctx, agent, { path: 'concepts/go.md', title: 'Go', type: 'concept', body: 'Go notes.' })
    await writePage(ctx, agent, { path: 'syntheses/ref.md', title: 'Ref', type: 'synthesis', body: 'See [[go]].' })

    expect(commandText(await runCommand(ctx, agent, '/wiki route Go'))).toContain('concepts/go.md')
    expect(commandText(await runCommand(ctx, agent, '/wiki route nonexistent-xyz'))).toContain('No page matched')
    expect((await runCommand(ctx, agent, '/wiki route')).kind).toBe('error')

    expect(commandText(await runCommand(ctx, agent, '/wiki candidates'))).toContain('No review candidates')
    const cand = await ctx.wikiVault.addCandidate({ title: 'Note', summary: 'Body' })
    expect(commandText(await runCommand(ctx, agent, '/wiki candidates'))).toContain(cand.id)

    expect((await runCommand(ctx, agent, '/wiki review')).kind).toBe('error')
    expect((await runCommand(ctx, agent, `/wiki review ${cand.id}`)).kind).toBe('error')

    const stubRegistry: Partial<AgentRegistry> = {
      async create(options) {
        const session = Session.create(options.sessionId ?? SessionId('wiki-review-cmd'))
        const reviewAgent: Agent = { ...createAgent(session.id), session, followup: () => {} }
        return { agent: reviewAgent, dispose: async () => {} }
      },
    }
    ctx.provide('agents', stubRegistry as AgentRegistry)

    const revCand = await runCommand(ctx, agent, `/wiki review ${cand.id}`)
    expect(revCand.kind).toBe('success')
    expect(commandText(revCand)).toContain('wiki-review-')
    expect(commandText(await runCommand(ctx, agent, '/wiki candidates'))).toContain('-> wiki-review-')

    await ctx.wikiVault.addSource(brandSourcePath('notes/raw.md'), 'Raw text')
    const revSrc = await runCommand(ctx, agent, '/wiki review notes/raw.md')
    expect(revSrc.kind).toBe('success')

    expect((await runCommand(ctx, agent, '/wiki rename only-one')).kind).toBe('error')
    const renamed = await runCommand(ctx, agent, '/wiki rename concepts/go.md concepts/golang.md')
    expect(commandText(renamed)).toContain('updated 1 referrer(s): syntheses/ref.md')

    expect((await runCommand(ctx, agent, '/wiki delete')).kind).toBe('error')
    const deleted = await runCommand(ctx, agent, '/wiki delete concepts/golang.md')
    expect(commandText(deleted)).toContain('Deleted concepts/golang.md.')

    const renamedSolo = await runCommand(ctx, agent, '/wiki rename syntheses/ref.md syntheses/ref2.md')
    expect(commandText(renamedSolo)).toBe('Renamed syntheses/ref.md -> syntheses/ref2.md.')

    // Truncated route output + session cwd forwarding
    const { ctx: tightCtx } = await boot({ autoRouteMaxChars: 500 })
    const cwdSession = Session.create(SessionId('commands-cwd'), undefined, {
      version: SESSION_FORMAT_VERSION,
      id: SessionId('commands-cwd'),
      createdAt: 0,
      cwd: '/work/prism-agent',
      isSeeded: false,
    })
    const cwdAgent: Agent = { ...createAgent('commands-cwd'), session: cwdSession }
    await writePage(tightCtx, cwdAgent, {
      path: 'concepts/big.md', title: 'Big Topic', type: 'concept', body: 'X'.repeat(7000),
    })
    const routedTight = commandText(await runCommand(tightCtx, cwdAgent, '/wiki route Big Topic'))
    expect(routedTight).toContain('truncated to budget')
  })
})

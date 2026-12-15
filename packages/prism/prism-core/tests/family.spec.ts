/**
 * Family-report behavior driven through the real surfaces: the mounted
 * service, the command registry, and sibling service presence on one context.
 */

import { Context } from '@deepseek-ai/cordis'
import TimerPlugin from '@deepseek-ai/cordis-plugin-timer'
import type { Agent, Inbox } from '@deepseek-ai/dsh-agent'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { buildSessionHeader, checkSessionLog, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Session } from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import PrismCore from '../src/index.ts'
import * as CoreCommands from '../src/commands.ts'
import { familyOf } from '../src/family.ts'
import WikiVaultService from '../../prism-wiki/src/index.ts'

/**
 * Mount the core service, its command row, and the command registry.
 * @param config - configuration overrides for the core service.
 * @returns the live context, owned by the caller (dispose its fiber).
 */
async function mountCore(config: Record<string, unknown> = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(TimerPlugin)
  await ctx.plugin(PrismCore, config)
  await ctx.plugin(CoreCommands)
  return ctx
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
 * One hand-built agent identity, enough for the command registry's dispatch path.
 * @param id - the session identity.
 * @returns a live agent handle.
 */
function createAgent(id: string): Agent {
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
 * Run `/prism` through the real command registry.
 * @param ctx - a context mounted by {@link mountCore}.
 * @returns the report text.
 */
async function runPrismCommand(ctx: Context): Promise<string> {
  const execution = await ctx.commands.execute(createAgent('session-prism'), '/prism', [], new AbortController().signal)
  if (execution === undefined) throw new Error('the command registry resolved no /prism command')
  if (execution.result.kind !== 'success') throw new Error(`the command settled as ${execution.result.kind}`)
  return execution.result.text ?? ''
}

describe('familyOf', () => {
  it('reports every member absent on a bare context', () => {
    const entries = familyOf(new Context())
    const byId = new Map(entries.map(entry => [entry.id, entry]))
    expect(entries.length).toBe(6)
    expect(byId.get('core')?.loaded).toBe(false)
    expect(byId.get('memory')?.loaded).toBe(false)
    expect(byId.get('wiki')?.loaded).toBe(false)
  })

  it('flips members to loaded once their services are provided', async () => {
    const vaultRoot = await mkdtemp(join(tmpdir(), 'prism-core-family-'))
    onTestFinished(() => { void rm(vaultRoot, { recursive: true, force: true }) })
    const ctx = await mountCore()
    // The projection registry registers each unit's state on `sessionData`, so
    // a provider must be live before the vault service mounts its unit.
    await ctx.plugin(MemorySessionDataService)
    // The vault service registers through these two registries.
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(WikiVaultService, { vaultRoot })
    const byId = new Map(familyOf(ctx).map(entry => [entry.id, entry]))
    expect(byId.get('core')?.loaded).toBe(true)
    expect(byId.get('wiki')?.loaded).toBe(true)
    expect(byId.get('memory')?.loaded).toBe(false)
  })
})

describe('the /prism command', () => {
  it('prints one line per member with presence and the off curator state', async () => {
    const ctx = await mountCore({ curatorEnabled: false })
    const text = await runPrismCommand(ctx)
    expect(text).toContain('Prism family:')
    expect(text).toContain('core')
    expect(text).toContain('loaded')
    expect(text).toContain('memory')
    expect(text).toContain('absent')
    expect(text).toContain("Curator: off (enable it on the memory page's Daily patrol tab to schedule the daily passes)")
  })

  it('prints the daily hour and the auto-review switch once the curator is configured', async () => {
    const ctx = await mountCore({ curatorHour: 3, wikiCuratorAutoReview: true, wikiPromotion: false })
    const text = await runPrismCommand(ctx)
    expect(text).toContain('Curator: daily at 03:00 (wiki auto-review on, promotion off)')
  })

  it('renders the report lines through the pure renderer', () => {
    const text = CoreCommands.renderFamilyReport([
      { id: 'core', packageName: '@prism/prism-core', serviceKey: 'prismCore', role: 'r1', loaded: true },
      { id: 'memory', packageName: '@prism/prism-memory', serviceKey: 'prismMemory', role: 'r2', loaded: false },
    ])
    expect(text).toBe('Prism family:\n  core    loaded  r1\n  memory  absent  r2')
  })
})

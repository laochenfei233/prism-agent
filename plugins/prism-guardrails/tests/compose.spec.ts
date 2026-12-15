/**
 * Behavior suite for the Compose mode entry.
 *
 * The spec drives the REAL system-prompt registry, command runtime, and — when
 * the ledger is mounted — the real projection registry and tool runtime, so the
 * assertions are on what a session actually reads: the assembled prompt section
 * and the text a human gets back from each slash command. Phase layering is
 * asserted through the pure sectionText/activeBlock pair and through one
 * assembled section driven by a live ledger update.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService, createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as Compose from '../src/compose.ts'
import LedgerLedger, { WORKFLOW_PHASES } from '../src/ledger.ts'
import type * as Ledger from '../src/ledger.ts'

/** A ledger fixture naming a mid-workflow phase. */
const LEDGER: Ledger.RecoveryLedger = {
  feature: 'context-recovery-map',
  phase: 'verify',
  task: 'T8 gates',
  completedTasks: ['T1', 'T2', 'T3'],
  next: 'run the gates',
  constraints: ['no spec shortcuts'],
  verification: ['vitest: pass'],
  blockers: [],
  agents: [],
  maps: ['core'],
}

/** Boot the registries the entry contributes to and return one live agent. */
async function harness(
  config: Compose.Config = {},
  options: { ledger?: boolean } = {},
): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  if (options.ledger === true) {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await ctx.plugin(LedgerLedger)
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(Compose, config)
    const agent = await ctx.agentLoop.create(SessionId('compose-session'), { provider: 'mock', model: 'mock' })
    return { ctx, agent }
  }
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(Compose, config)
  const session = await createLiveSession(ctx, { id: SessionId('compose-session') })
  const agent = {
    id: session.id,
    session,
    inject: () => undefined,
    options: { provider: 'mock', model: 'mock' },
  } as unknown as Agent
  return { ctx, agent }
}

/** The assembled prompt as this agent reads it. */
async function promptOf(ctx: Context, agent: Agent): Promise<string> {
  return renderPrompt(await ctx.systemPrompt.assemble({ agent, scope: agent }))
}

/** Run one slash command as the agent and return its text. */
async function run(ctx: Context, agent: Agent, line: string): Promise<string> {
  const execution = await ctx.commands.execute(agent, line, [], new AbortController().signal)
  return execution?.result.text ?? ''
}

describe('compose mode section', () => {
  it('is silent until a level or the long-task rule turns it on', async () => {
    const { ctx, agent } = await harness()
    expect(await promptOf(ctx, agent)).not.toContain('COMPOSE')
  })

  it('carries the kernel and only the first phase before a ledger exists', async () => {
    const lite = await harness({ level: 'lite' })
    const litePrompt = await promptOf(lite.ctx, lite.agent)
    expect(litePrompt).toContain('COMPOSE (level: lite)')
    expect(litePrompt).toContain('Orient → Spec → Implement → Verify → Review')
    expect(litePrompt).toContain('1. Orient')
    expect(litePrompt).not.toContain('2. Spec')
    expect(litePrompt).not.toContain('Grill')
    expect(litePrompt).toContain('workflow_update')

    const full = await harness({ level: 'full' })
    const fullPrompt = await promptOf(full.ctx, full.agent)
    expect(fullPrompt).toContain('COMPOSE (level: full)')
    expect(fullPrompt).toContain('1. Orient')
    expect(fullPrompt).not.toContain('2. Grill')
    expect(fullPrompt).not.toContain('9. Finish')
  })

  it('carries only the active phase once the ledger names one', () => {
    const lite = Compose.sectionText('lite', LEDGER)
    expect(lite).toContain('4. Verify')
    expect(lite).not.toContain('1. Orient')
    expect(lite).not.toContain('3. Implement')
    expect(lite).not.toContain('Grill')

    const full = Compose.sectionText('full', { ...LEDGER, phase: 'spec' })
    expect(full).toContain('3. Spec')
    expect(full).not.toContain('2. Grill')
    expect(full).not.toContain('9. Finish')
  })

  it('falls back to the closest earlier phase a level carries', () => {
    const lite = Compose.sectionText('lite', { ...LEDGER, phase: 'finalize' })
    expect(lite).toContain('5. Review')
    expect(lite).not.toContain('8. Finalize')
  })

  it('carries the handoff-packet rule in the implement phase and the recovery pointer', () => {
    const implement = Compose.sectionText('full', { ...LEDGER, phase: 'implement' })
    expect(implement).toContain('5. Implement')
    expect(implement).toContain('handoff packet')
    expect(implement).toContain('code-map updates')
    expect(implement).toContain('code-map index')
  })

  it('never re-renders the ledger snapshot the surface already carries', () => {
    expect(Compose.sectionText('lite', LEDGER)).not.toContain('Workflow ledger')
  })

  it('carries exactly one phase block, and the layered section is smaller than the unlayered list', () => {
    const variants = WORKFLOW_PHASES.map(phase => Compose.sectionText('full', { ...LEDGER, phase }))
    for (const text of variants) {
      expect(text.match(/^\d+\. .+$/gmu)).toHaveLength(1)
    }
    const lines = variants[0]!.split('\n')
    const blockAt = lines.findIndex(line => /^\d+\. /u.test(line))
    const kernelLength = lines.filter((_, index) => index !== blockAt).join('\n').length
    const blockLengths = variants.map(text => text.split('\n').find(line => /^\d+\. /u.test(line))!.length)
    // What the unlayered rendering would have carried: the kernel plus every
    // block, separated by the blank line between blocks.
    const unlayered = kernelLength + blockLengths.reduce((sum, length) => sum + length, 0) + 8
    const layered = variants[0]!.length
    expect(layered).toBeLessThan(unlayered)
    expect(unlayered - layered).toBeGreaterThan(1000)
  })

  it('refuses a level the mode cannot run', () => {
    expect(() => Compose.resolveLevel('turbo')).toThrow('compose level must be one of')
  })
})

describe('compose section with a live ledger', () => {
  it('switches the active phase rules after a workflow_update call', async () => {
    const { ctx, agent } = await harness({ level: 'lite' }, { ledger: true })
    const before = await promptOf(ctx, agent)
    expect(before).toContain('1. Orient')

    const result = await executeModelToolFixture(ctx, {
      callId: 'compose-ledger-call',
      name: 'workflow_update',
      arguments: { phase: 'verify', feature: 'demo' },
      agent,
      signal: new AbortController().signal,
    })
    expect(result.isError).toBe(false)

    const after = await promptOf(ctx, agent)
    expect(after).toContain('4. Verify')
    expect(after).not.toContain('1. Orient')
    // The snapshot rides the surface as a message, not the prompt: the section
    // renders only the rules and never re-renders the ledger text.
    expect(after).not.toContain('Workflow ledger')
  })

  it('keeps the section silent at off even with a live ledger', async () => {
    const { ctx, agent } = await harness({ level: 'off' }, { ledger: true })
    await executeModelToolFixture(ctx, {
      callId: 'compose-ledger-call',
      name: 'workflow_update',
      arguments: { phase: 'verify', feature: 'demo' },
      agent,
      signal: new AbortController().signal,
    })
    expect(await promptOf(ctx, agent)).not.toContain('COMPOSE')
  })
})

describe('compose automatic rule', () => {
  it('switches to lite at the configured step count and never before it', () => {
    const rules = Compose.resolveAutoRules({ autoLongTaskSteps: 3 })
    expect(Compose.autoLevel(rules, 2)).toBeUndefined()
    expect(Compose.autoLevel(rules, 3)).toBe('lite')
  })

  it('stays off when the rule is disabled', () => {
    const rules = Compose.resolveAutoRules({ autoLongTaskSteps: 0 })
    expect(Compose.autoLevel(rules, 10_000)).toBeUndefined()
  })

  it('rejects a non-integer or negative step count at load', () => {
    expect(() => Compose.resolveAutoRules({ autoLongTaskSteps: -1 })).toThrow('autoLongTaskSteps must be an integer >= 0')
    expect(() => Compose.resolveAutoRules({ autoLongTaskSteps: 2.5 })).toThrow('autoLongTaskSteps must be an integer >= 0')
  })
})

describe('compose command', () => {
  it('reports the level and lists the gestures', async () => {
    const { ctx, agent } = await harness({ level: 'lite' })
    const text = await run(ctx, agent, '/compose-next')
    expect(text).toContain('Compose mode: lite.')
    expect(text).toContain('/compose-next full')
  })

  it('switches level and gives the section back to the automatic rule', async () => {
    const { ctx, agent } = await harness({ level: 'off' })
    expect(await run(ctx, agent, '/compose-next full')).toBe('Compose mode: full.')
    expect(await promptOf(ctx, agent)).toContain('COMPOSE (level: full)')

    expect(await run(ctx, agent, '/compose-next off')).toBe('Compose mode is off. `/compose-next lite|full` turns it on.')
    expect(await promptOf(ctx, agent)).not.toContain('COMPOSE')

    expect(await run(ctx, agent, '/compose-next auto')).toContain('Compose mode is off.')
  })

  it('rejects an unknown level by name', async () => {
    const { ctx, agent } = await harness()
    expect(await run(ctx, agent, '/compose-next turbo')).toContain('unknown level "turbo"')
  })
})

/**
 * The `memory_remember` transient-progress admission gate.
 *
 * Task status is not knowledge. Under the default `reject` admission the tool
 * refuses the write; `pending` routes it through the review tier; `allow`
 * stores it as any other claim. Durable claims never meet the gate.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAgent, mountMemory } from './fixtures/harness.ts'

const owned: Context[] = []

afterEach(async () => {
  for (const ctx of owned.splice(0)) await ctx.fiber.dispose()
})

const TRANSIENT = 'the migration is still in progress'
const DURABLE = 'the default storage backend is sqlite'

/** One `memory_remember` call through the real tool executor. */
async function remember(ctx: Context, agent: Agent, text: string): Promise<Awaited<ReturnType<typeof executeModelToolFixture>>> {
  return await executeModelToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId(`admission-${text.length}-${text.slice(0, 12)}`),
    name: 'memory_remember',
    arguments: { text },
    agent,
  })
}

describe('the transient-progress admission gate', () => {
  it('refuses a progress claim under the default reject admission', async () => {
    const ctx = await mountMemory({ tools: true })
    owned.push(ctx)
    const agent = await createAgent(ctx, 'gate-reject')

    const refused = await remember(ctx, agent, TRANSIENT)
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('PRISM_MEMORY_TRANSIENT_PROGRESS')
    expect(ctx.prismMemory.search('migration', undefined)).toHaveLength(0)
  })

  it('routes a progress claim through the review tier under pending admission', async () => {
    const ctx = await mountMemory({ tools: true, config: { progressAdmission: 'pending' } })
    owned.push(ctx)
    const agent = await createAgent(ctx, 'gate-pending')

    const stored = await remember(ctx, agent, TRANSIENT)
    expect(stored.isError).toBe(false)

    const hits = ctx.prismMemory.search('migration', undefined)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.record.status).toBe('pending')
  })

  it('stores a progress claim like any other under allow admission', async () => {
    const ctx = await mountMemory({ tools: true, config: { progressAdmission: 'allow' } })
    owned.push(ctx)
    const agent = await createAgent(ctx, 'gate-allow')

    const stored = await remember(ctx, agent, TRANSIENT)
    expect(stored.isError).toBe(false)

    const hits = ctx.prismMemory.search('migration', undefined)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.record.status).toBe('active')
  })

  it('never meets the gate on a durable claim', async () => {
    const ctx = await mountMemory({ tools: true })
    owned.push(ctx)
    const agent = await createAgent(ctx, 'gate-durable')

    const stored = await remember(ctx, agent, DURABLE)
    expect(stored.isError).toBe(false)

    const hits = ctx.prismMemory.search('sqlite', undefined)
    expect(hits).toHaveLength(1)
  })
})

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import * as Ponytail from '../src/ponytail.ts'

describe('probe', () => {
  it('full harness mount, inspect error surfacing', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(CommandRuntime)
    console.log('ctx.systemPrompt:', typeof ctx.systemPrompt)
    let outcome = 'resolved'
    try {
      const fiber = ctx.plugin(Ponytail, { level: 'turbo' as Ponytail.PonytailLevel })
      await new Promise(resolve => setTimeout(resolve, 50))
      console.log('fiber state after tick:', String(fiber.state))
      await fiber
    } catch (error) {
      outcome = `rejected: ${(error as Error).message}`
    }
    console.log('OUTCOME:', outcome)
    expect(true).toBe(true)
  })
})

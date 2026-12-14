/**
 * Test-only plugin that creates the overlay's one root Agent through
 * `ctx.agents`, replacing the `agents:` config key rc.1 removed from
 * `agent-loop`'s schema.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
// The Loader imports this fixture under plain Node, where no workspace path
// mapping applies, so its runtime dependency is the checkout's built package.
import { SessionId } from '../../../../packages/core/session/lib/index.js'

/** Fixture plugin name. */
export const name = 'capability-root-agent'
/** Services that must be active before fixture creation runs. */
export const inject = ['agents', 'agentLoop']

/**
 * Create the fixture root Agent and bind its handle to this plugin's lifetime.
 *
 * The parameters are the ones the removed `agents:` key carried: the `main`
 * session, the scripted model's route, and the driver's working directory.
 *
 * @param ctx - Loader context whose Agent registry creates the Agent.
 * @returns after the Agent is published.
 */
export async function apply(ctx: Context): Promise<void> {
  const handle = await ctx.agents.create({
    sessionId: SessionId('main'),
    meta: { cwd: process.cwd() },
    agentOptions: { provider: 'capability-mock', model: 'capability-mock' },
  })
  ctx.effect(() => () => handle.dispose(), 'capability-root-agent.handle')
}

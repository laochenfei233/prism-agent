/**
 * Persona injection: a subject-less listener on the system-prompt/assemble
 * waterfall appends the bound role's persona to bot-driven sessions. The
 * appended section rides the system/message admission, so the prompt stays
 * reconstructable from the session log; the text itself persists in the bot
 * store and survives restarts.
 *
 * @module @prism/prism-pocket/bots
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import type { BotStore } from './store.ts'

/** The section name the listener appends; stable so admission dedupes. */
export const POCKET_PERSONA_SECTION = 'POCKET_BOT_PERSONA'

/** The structural face of the system-prompt service the installer reads. */
interface SectionOrderFace {
  getSectionOrder(name: string): number
}

/**
 * The persona text bound to one session, read off the store.
 * @param store - the bot store.
 * @param sessionId - the session being assembled, when the caller has one.
 * @returns the persona text; empty when the session binds no role with one.
 */
export function personaOf(store: BotStore, sessionId: string | undefined): string {
  if (sessionId === undefined) return ''
  return store.roleBySession(sessionId)?.role.persona ?? ''
}

/**
 * Append the persona section to one assembled presentation.
 * @param assembly - the presentation the waterfall produced.
 * @param persona - the persona text; empty appends nothing.
 * @param order - the canonical order, just past the deployment persona prefix.
 * @returns the same presentation.
 */
export function appendPersona(assembly: PromptPresentation, persona: string, order: number): PromptPresentation {
  if (persona.length === 0) return assembly
  assembly.sections.push({ name: POCKET_PERSONA_SECTION, order, text: persona })
  return assembly
}

/**
 * The waterfall listener: delegates first, then appends the bound role's
 * persona. Waterfall listeners must call next() — returning early would
 * short-circuit the chain.
 * @param store - the bot store.
 * @param order - the canonical section order.
 * @returns the listener.
 */
export function personaListener(store: BotStore, order: number): (
  assembly: PromptPresentation,
  context: { session?: { id?: string } },
  next: () => Promise<PromptPresentation>,
) => Promise<PromptPresentation> {
  return async (_assembly, context, next) => appendPersona(await next(), personaOf(store, context.session?.id), order)
}

/**
 * Install the persona listener. The system-prompt service is an enhancement,
 * not the delivery path: a host without it keeps the bot working, so the
 * installer degrades loudly instead of refusing the plugin.
 * @param ctx - host context.
 * @param store - the bot store.
 */
export function installPersona(ctx: Context, store: BotStore): void {
  const face = ctx.get('systemPrompt') as SectionOrderFace | undefined
  if (face === undefined || typeof face.getSectionOrder !== 'function') {
    ctx.logger.warn('pocket bots: the systemPrompt service is absent; bot personas are disabled')
    return
  }
  const order = face.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1
  ctx.effect(() => ctx.on('system-prompt/assemble', personaListener(store, order)), 'pocket: bot persona')
}

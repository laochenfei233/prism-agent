/**
 * The `/prism` operator command: the family report.
 *
 * Everything here is inspection a person runs deliberately — which Prism
 * plugins are loaded and what each is for. It costs no tool schema, so the
 * cached request prefix is unchanged by it, and the model has no way to
 * invoke it.
 *
 * @module @prism/prism-core/commands
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { PrismFamilyEntry } from './family.ts'
import { curatorRowStates } from './schedule.ts'
import type { PrismCoreService } from './service.ts'

/** Cordis plugin name for the command registrant. */
export const name = 'prism-core-commands'

/** Registries this row contributes to. */
export const inject = ['commands', 'prismCore'] as const

/**
 * Render the family report: one line per member with its presence and role.
 * @param entries - the probed family entries, in presentation order.
 * @returns the operator-facing report text.
 */
export function renderFamilyReport(entries: readonly PrismFamilyEntry[]): string {
  const width = Math.max(...entries.map(entry => entry.id.length))
  const lines = entries.map(entry =>
    `  ${entry.id.padEnd(width)}  ${entry.loaded ? 'loaded' : 'absent'}  ${entry.role}`)
  return ['Prism family:', ...lines].join('\n')
}

/**
 * Handle one `/prism` invocation.
 * @param ctx - the context the family is probed against and the rows read from.
 * @param core - the live core service.
 * @param _invocation - the invocation; the report takes no arguments today.
 * @returns the report as a successful command result.
 */
export async function execute(ctx: Context, core: PrismCoreService, _invocation: CommandInvocation): Promise<CommandResult> {
  const settings = core.curatorSettings()
  const hourLine = settings.enabled
    ? `Curator: daily at ${String(settings.hour).padStart(2, '0')}:00 (wiki auto-review ${settings.wikiAutoReview ? 'on' : 'off'}, promotion ${settings.wikiPromotion ? 'on' : 'off'})`
    : "Curator: off (enable it on the memory page's Daily patrol tab to schedule the daily passes)"
  const rows = await curatorRowStates(ctx)
  const rowLines = rows.map(row => `  ${row.title}: ${row.state}`)
  return { kind: 'success', text: [renderFamilyReport(core.family()), hourLine, ...rowLines].join('\n') }
}

/**
 * Register the `/prism` command.
 * @param ctx - context with the command registry and the core service.
 */
export function apply(ctx: Context): void {
  const core = ctx.prismCore
  ctx.effect(function* () {
    yield ctx.commands.register({
      // The id is the compile-time brand over a plain string; the shared brand
      // helper produces the same value without importing the provider's runtime.
      definitionId: brandString<CommandDefinitionId>('@prism/prism-core'),
      name: 'prism',
      description: 'Show the Prism family status',
      handler: invocation => execute(ctx, core, invocation),
    })
  }, 'prism-core-commands lifecycle')
}

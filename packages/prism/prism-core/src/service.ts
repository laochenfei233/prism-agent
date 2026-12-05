/**
 * The Prism core service: the family's Host-side core, provided as
 * `ctx.prismCore`.
 *
 * The service holds no durable state and issues no model request. It reports
 * the family from the live context, and it owns the curator scheduling that
 * runs the memory and wiki hygiene passes on the host schedule service: one
 * daily row per present sibling, the reserved curator session answering with
 * report frames this service furnishes. Compositions without the schedule
 * service keep every surface except the rows.
 *
 * @module @prism/prism-core/service
 */

import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { familyOf, type PrismFamilyEntry } from './family.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Prism family's Host-side core service. */
    prismCore: PrismCoreService
  }
}

/** Deployment-owned curator choices. */
export interface Config {
  /** Hour of day (0–23, host time zone) the curator passes run at; unset keeps scheduling off. */
  curatorHour: Volatile<number | undefined>
  /** Whether a wiki pass reporting lint findings dispatches one lint review by itself. */
  wikiCuratorAutoReview: Volatile<boolean>
}

/**
 * The Prism family's Host-side core service.
 */
export class PrismCoreService extends Service {
  /** Deployment-owned curator choices, all runtime-changeable. */
  static readonly Config = z.object({
    curatorHour: z.number().step(1).min(0).max(23).volatile(),
    wikiCuratorAutoReview: z.boolean().default(false).volatile(),
  })

  /**
   * @param ctx - Owning Cordis context.
   * @param config - Validated deployment configuration.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'prismCore')
    this.config = config
  }

  private readonly config: Config

  /**
   * The curator choices this deployment runs with.
   * @returns the configured hour (unset keeps scheduling off) and the wiki auto-review switch.
   */
  curatorSettings(): { readonly hour: number | undefined, readonly wikiAutoReview: boolean } {
    return {
      hour: this.config.curatorHour.get(),
      wikiAutoReview: this.config.wikiCuratorAutoReview.get(),
    }
  }

  /**
   * The known Prism members with their live presence on this context.
   * @returns one entry per family member, in presentation order.
   */
  family(): PrismFamilyEntry[] {
    return familyOf(this.ctx)
  }
}

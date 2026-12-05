/**
 * The Prism core service: the family's Host-side core, provided as
 * `ctx.prismCore`.
 *
 * The service holds no durable state and issues no model request. It reports
 * the family from the live context, and it owns the curator scheduling: one
 * daily schedule row per present sibling (memory, wiki), the reserved curator
 * session answering with report frames this service furnishes on the
 * `agent/pre-step` waterfall. Compositions without the schedule service or a
 * sibling keep every other surface.
 *
 * @module @prism/prism-core/service
 */

// Type-only: activates the `loader/volatile-update` merge the row state
// machine re-arms through when the curator hour is edited live, and the
// `ctx.timeout` merge the post-boot re-read arms through.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/cordis-plugin-timer'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import z from '@deepseek-ai/schemastery'
import { familyOf, type PrismFamilyEntry } from './family.ts'
import {
  curatorFrame,
  isScheduleDelivery,
  memoryCuratorViewOf,
  runMemoryPass,
  runWikiPass,
  wikiCuratorViewOf,
} from './passes.ts'
import {
  ensureCuratorRow,
  hostTimeZone,
  MEMORY_CURATOR_TITLE,
  memoryCuratorBrief,
  scheduleViewOf,
  wikiCuratorBrief,
  WIKI_CURATOR_TITLE,
} from './schedule.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Prism family's Host-side core service. */
    prismCore: PrismCoreService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** One curator pass report frame. */
    'prism-core': { kind: 'prism-core' } & ContextFormed
    /**
     * The schedule delivery source, declared identically to the schedule
     * package's own merge (its runtime entry is outside this program), so the
     * delivery filter reads the same union a deployment composes.
     */
    'schedule': { kind: 'schedule' } & ContextFormed
  }
}

/** Delay before the post-boot re-read, so later bundle layers have mounted. */
const CURATOR_ENSURE_DELAY_MS = 3_000

/** Deployment-owned curator choices. */
export interface Config {
  /** Whether the daily curator passes run at all; `false` deletes the owned rows and creates none. */
  curatorEnabled: Volatile<boolean>
  /** Hour of day (0–23, host time zone) the curator passes run at. */
  curatorHour: Volatile<number>
  /** Whether a wiki pass reporting lint findings dispatches one lint review by itself. */
  wikiCuratorAutoReview: Volatile<boolean>
  /** Whether the memory pass files each promoted claim as one wiki review candidate. */
  wikiPromotion: Volatile<boolean>
}

/**
 * The Prism family's Host-side core service.
 */
export class PrismCoreService extends Service {
  /** The kernel timer plugin backs the post-boot re-read. */
  static inject = ['timer']

  /** Deployment-owned curator choices, all runtime-changeable. */
  static readonly Config = z.object({
    curatorEnabled: z.boolean().default(true).volatile(),
    curatorHour: z.number().step(1).min(0).max(23).default(4).volatile(),
    wikiCuratorAutoReview: z.boolean().default(false).volatile(),
    wikiPromotion: z.boolean().default(true).volatile(),
  })

  /**
   * @param ctx - Owning Cordis context.
   * @param config - Validated deployment configuration.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'prismCore')
    this.config = config
  }

  /** The curator session the memory row reserved, when its row exists. */
  private memorySession: SessionId | undefined = undefined

  /** The curator session the wiki row reserved, when its row exists. */
  private wikiSession: SessionId | undefined = undefined

  /** Deliveries this service already ran a pass for, keyed by message object. */
  private readonly ranDeliveries = new WeakSet<object>()

  private readonly config: Config

  /** Register the pre-step curator trigger, arm the rows, and re-arm on live config edits. */
  [Service.init](): void {
    this.ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind !== 'enter' || signal.aborted) return decision
      const frame = await this.curatorFrameFor(agent.session.id, decision.messages)
      if (frame === undefined) return decision
      return { ...decision, messages: [...decision.messages, frame] }
    }, { prepend: true })
    void this.ensureCuratorRows()
    // Bundle layers compose before the profile's local plugin rows, so the
    // sibling services may arrive after this plugin's init; re-read the rows
    // once boot has settled, and again on every live config edit.
    /* v8 ignore next -- fires post-boot; shares ensureCuratorRows with the tested paths */
    this.ctx.timeout(() => { void this.ensureCuratorRows() }, CURATOR_ENSURE_DELAY_MS)
    this.ctx.on('loader/volatile-update', () => {
      void this.ensureCuratorRows()
    })
  }

  /**
   * The curator choices this deployment runs with.
   * @returns the enabled switch, the configured hour, and the wiki auto-review switch.
   */
  curatorSettings(): {
    readonly enabled: boolean
    readonly hour: number
    readonly wikiAutoReview: boolean
    readonly wikiPromotion: boolean
  } {
    return {
      enabled: this.config.curatorEnabled.get(),
      hour: this.config.curatorHour.get(),
      wikiAutoReview: this.config.wikiCuratorAutoReview.get(),
      wikiPromotion: this.config.wikiPromotion.get(),
    }
  }

  /**
   * The known Prism members with their live presence on this context.
   * @returns one entry per family member, in presentation order.
   */
  family(): PrismFamilyEntry[] {
    return familyOf(this.ctx)
  }

  /**
   * The curator sessions the owned rows reserved.
   * @returns the reserved session ids, memory first, without an absent row.
   */
  curatorSessions(): readonly SessionId[] {
    return [this.memorySession, this.wikiSession].filter(id => id !== undefined)
  }

  /** Serializes row ensures: init, the post-boot re-read, and volatile updates never race. */
  private ensureInFlight: Promise<void> = Promise.resolve()

  /**
   * Drive every sibling row to its configured state; concurrent callers chain
   * behind one in-flight ensure, so two overlapping reads can never both
   * create an owned row. A failure is logged and otherwise dropped, because
   * scheduling must never break the plugin. This is the entry the
   * `loader/volatile-update` event re-arms through.
   */
  ensureCuratorRows(): Promise<void> {
    const next = this.ensureInFlight.then(() => this.ensureRows()).catch((cause: unknown) => {
      /* v8 ignore next -- sibling rows reject with Errors; the string arm is a defensive fallback */
      this.ctx.logger.warn('prism-core: curator rows not updated:', cause instanceof Error ? cause.message : String(cause))
    })
    this.ensureInFlight = next
    return next
  }

  /**
   * Ensure one owned schedule row per present sibling, and track the session
   * each row reserved.
   */
  private async ensureRows(): Promise<void> {
    const schedule = scheduleViewOf(this.ctx)
    // An undefined hour is the row machine's off state: owned rows are deleted
    // and none is created, so the enabled switch reuses that path.
    const hour = this.config.curatorEnabled.get() ? this.config.curatorHour.get() : undefined
    if (schedule === undefined) {
      this.memorySession = undefined
      this.wikiSession = undefined
      return
    }
    const siblings = [
      { title: MEMORY_CURATOR_TITLE, brief: memoryCuratorBrief(), present: memoryCuratorViewOf(this.ctx) !== undefined },
      { title: WIKI_CURATOR_TITLE, brief: wikiCuratorBrief(), present: wikiCuratorViewOf(this.ctx) !== undefined },
    ]
    for (const sibling of siblings) {
      const outcome = await ensureCuratorRow(schedule, sibling, hour, hostTimeZone())
      const reserved = outcome.entry?.target?.kind === 'new_once' ? outcome.entry.target.sessionId : undefined
      if (sibling.title === MEMORY_CURATOR_TITLE) this.memorySession = reserved
      else this.wikiSession = reserved
    }
  }

  /**
   * The sibling a session is the reserved curator session of.
   * @param sessionId - the entering session.
   * @returns `'memory'` or `'wiki'` for a curator session, else `undefined`.
   */
  private siblingFor(sessionId: SessionId): 'memory' | 'wiki' | undefined {
    if (this.memorySession !== undefined && sessionId === this.memorySession) return 'memory'
    if (this.wikiSession !== undefined && sessionId === this.wikiSession) return 'wiki'
    return undefined
  }

  /**
   * The report frame one delivery earns, or `undefined` when this step is not
   * a curator delivery.
   *
   * A pass runs at most once per delivered message; a pass that throws is
   * named in the frame instead of failing the step.
   * @param sessionId - the entering session.
   * @param messages - the messages admitted to the step.
   * @returns the frame to append, or `undefined`.
   */
  private async curatorFrameFor(sessionId: SessionId, messages: readonly UserMessage[]): Promise<UserMessage | undefined> {
    const sibling = this.siblingFor(sessionId)
    if (sibling === undefined) return undefined
    const deliveries = messages.filter(message => isScheduleDelivery(message) && !this.ranDeliveries.has(message))
    const delivery = deliveries[0]
    if (delivery === undefined) return undefined
    // One pass per step; only the first delivery is consumed, so a second one
    // sharing the batch earns its own report at the next step.
    this.ranDeliveries.add(delivery)
    try {
      const report = sibling === 'memory'
        ? await runMemoryPass(this.requireMemoryView(), {
          promotion: this.config.wikiPromotion.get(),
          wiki: wikiCuratorViewOf(this.ctx),
        })
        : await runWikiPass(this.requireWikiView(), this.config.wikiCuratorAutoReview.get())
      return curatorFrame(report.text, report.summary)
    } catch (cause) {
      /* v8 ignore next -- sibling passes reject with Errors; the string arm is a defensive fallback */
      const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)
      this.ctx.logger.warn(`prism-core: the ${sibling} curator pass failed:`, detail)
      const text = `The ${sibling} curator pass failed before it could report:\n${detail}\nNo store change is behind this report; run /prism for the family state.`
      return curatorFrame(text, `${sibling} curator pass failed`)
    }
  }

  /**
   * The memory view a pass needs.
   * @returns the narrowed view.
   * @throws when the memory plugin vanished between scheduling and delivery.
   */
  /* v8 ignore next 4 -- the sibling vanished between scheduling and delivery; the frame names it */
  private requireMemoryView() {
    const view = memoryCuratorViewOf(this.ctx)
    if (view === undefined) throw new Error('the memory plugin is not available for this curator pass')
    return view
  }

  /**
   * The wiki view a pass needs.
   * @returns the narrowed view.
   * @throws when the wiki plugin vanished between scheduling and delivery.
   */
  /* v8 ignore next 4 -- same vanish window, wiki side */
  private requireWikiView() {
    const view = wikiCuratorViewOf(this.ctx)
    if (view === undefined) throw new Error('the wiki plugin is not available for this curator pass')
    return view
  }
}

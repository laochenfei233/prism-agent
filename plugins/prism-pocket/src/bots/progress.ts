/**
 * Long-turn progress reports: a bot-bound turn that outlives the start
 * threshold reports its latest activity at a fixed interval until the turn
 * ends. Reports ride the normal chat delivery, not the push channel, and an
 * unbound session is simply never reported.
 *
 * @module @prism/prism-pocket/bots
 */

import type { BotChannelId } from './types.ts'

/** The delivery-policy slice that tunes progress reports. */
export interface ProgressConfig {
  readonly enabled: boolean
  /** Silence threshold: a turn shorter than this never reports. */
  readonly startAfterMs: number
  /** The interval between reports once the threshold passed. */
  readonly intervalMs: number
}

/** What the reporter needs to deliver and describe. */
export interface TurnProgressDeps {
  /** Resolve one session's reply target, when a bot bound it. */
  targetOf(sessionId: string): { readonly channel: BotChannelId; readonly chatId: string } | undefined
  /** Deliver one text to one chat. */
  send(channel: BotChannelId, chatId: string, text: string): Promise<void>
  /** The one-line description of the session's latest activity. */
  latestActivityOf(sessionId: string): string
}

/** The reporter: one threshold timer plus one tick interval per open turn. */
export class TurnProgressReporter {
  private readonly starts = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly ticks = new Map<string, ReturnType<typeof setInterval>>()
  private readonly deps: TurnProgressDeps
  private readonly config: ProgressConfig

  /**
   * @param deps - target resolution, delivery, and the activity describer.
   * @param config - the tuned policy; disabled reporters accept starts and do nothing.
   */
  constructor(deps: TurnProgressDeps, config: ProgressConfig) {
    this.deps = deps
    this.config = config
  }

  /**
   * Track one started turn; the first report fires after the silence
   * threshold, then every interval until the turn ends.
   * @param sessionId - the session the turn runs in.
   */
  turnStarted(sessionId: string): void {
    if (!this.config.enabled) return
    this.turnEnded(sessionId)
    this.starts.set(sessionId, setTimeout(() => {
      this.starts.delete(sessionId)
      void this.report(sessionId)
      this.ticks.set(sessionId, setInterval(() => { void this.report(sessionId) }, this.config.intervalMs))
    }, this.config.startAfterMs))
  }

  /** Stop tracking one turn; a finished or aborted turn never reports again. */
  turnEnded(sessionId: string): void {
    const start = this.starts.get(sessionId)
    if (start !== undefined) clearTimeout(start)
    this.starts.delete(sessionId)
    const tick = this.ticks.get(sessionId)
    if (tick !== undefined) clearInterval(tick)
    this.ticks.delete(sessionId)
  }

  /** Stop tracking every turn; plugin disposal. */
  dispose(): void {
    for (const sessionId of [...this.starts.keys(), ...this.ticks.keys()]) this.turnEnded(sessionId)
  }

  /** Deliver one report; an unbound session is skipped, the tracking survives a rebind. */
  private async report(sessionId: string): Promise<void> {
    const target = this.deps.targetOf(sessionId)
    if (target === undefined) return
    const activity = this.deps.latestActivityOf(sessionId)
    const detail = activity.length > 0 ? activity : '执行中 · working'
    await this.deps.send(target.channel, target.chatId, `仍在执行 · Still running: ${detail}`)
  }
}

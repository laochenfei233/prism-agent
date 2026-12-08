/**
 * Per-live-Agent browser session channel coordinator.
 *
 * Lazily opens one `channel_epoch` per live `Agent` on the active extension
 * WebSocket connection, serializes calls and multi-step sequences per Session
 * so page actions stay atomic, and binds channel teardown to `agent.ctx.effect`
 * so disposing a Session automatically releases every claimed/created tab lease.
 *
 * @module @prism/prism-browser/sessions
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { BrowserBridgeError, type BrowserExtensionBridge } from './bridge.ts'

interface AgentSessionEntry {
  channelEpoch: string | undefined
  tail: Promise<void>
  disposed: boolean
}

/** Bound sender handed to an exclusive session sequence. */
export type SessionCommandSender = (method: string, params: Record<string, unknown>) => Promise<unknown>

function toAbortError(reason: unknown): Error {
  if (reason instanceof Error) return reason
  const error = new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'Browser command cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Coordinates per-Session channels over one shared {@link BrowserExtensionBridge}.
 */
export class SessionBrowserHub {
  private readonly entries = new Map<Agent, AgentSessionEntry>()
  private readonly ownerCleanups = new Map<Agent, () => Promise<void>>()
  private disposing: Promise<void> | undefined

  constructor(
    private readonly ctx: Context,
    private readonly bridge: BrowserExtensionBridge,
  ) {}

  /**
   * Execute one extension command serialized inside `agent`'s session channel.
   * @param agent - exact live calling Agent from `exec.agent`.
   * @param method - wire method name.
   * @param params - wire method parameters.
   * @param signal - caller cancellation signal.
   * @returns raw extension command result.
   */
  run(
    agent: Agent | undefined,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.runSequence(agent, signal, send => send(method, params))
  }

  /**
   * Execute a multi-step sequence of commands atomically inside `agent`'s session
   * queue so concurrent tool calls in the same Session cannot interleave steps.
   * @param agent - exact live calling Agent from `exec.agent`.
   * @param signal - caller cancellation signal.
   * @param sequence - async sequence receiving a bound command sender.
   * @returns the sequence's resolved value.
   */
  runSequence<T>(
    agent: Agent | undefined,
    signal: AbortSignal,
    sequence: (send: SessionCommandSender) => Promise<T>,
  ): Promise<T> {
    if (agent === undefined || this.ctx.get('agents')?.get(agent.id) !== agent) {
      return Promise.reject(new ToolContextUnavailableError('Prism Browser tools require an exact live Agent'))
    }
    if (this.disposing !== undefined) {
      return Promise.reject(new BrowserBridgeError('Prism Browser plugin is shutting down.', 'BROWSER_EXTENSION_DISCONNECTED'))
    }
    if (signal.aborted) {
      return Promise.reject(toAbortError(signal.reason))
    }
    const entry = this.ensureEntry(agent)
    if (entry.disposed) {
      return Promise.reject(new BrowserBridgeError('Session browser channel is closed.', 'BROWSER_EXTENSION_DISCONNECTED'))
    }

    const send: SessionCommandSender = async (method, params) => {
      if (signal.aborted) throw toAbortError(signal.reason)
      if (entry.disposed || this.disposing !== undefined) {
        throw new BrowserBridgeError('Session browser channel is closed.', 'BROWSER_EXTENSION_DISCONNECTED')
      }
      if (entry.channelEpoch === undefined || !this.bridge.isChannelActive(entry.channelEpoch)) {
        entry.channelEpoch = this.bridge.openChannel(agent.session.id)
      }
      return this.bridge.sendCommand(entry.channelEpoch, method, params, signal)
    }

    const task = entry.tail.then(async () => {
      if (signal.aborted) throw toAbortError(signal.reason)
      if (entry.disposed || this.disposing !== undefined) {
        throw new BrowserBridgeError('Session browser channel is closed.', 'BROWSER_EXTENSION_DISCONNECTED')
      }
      return sequence(send)
    })
    entry.tail = task.then(() => undefined, () => undefined)
    return task
  }

  /** Close every active session channel and wait for pending operations to settle. */
  dispose(): Promise<void> {
    this.disposing ??= Promise.resolve().then(async () => {
      const agents = [...this.entries.keys()]
      await Promise.allSettled(agents.map(agent => this.closeAgent(agent)))
      await Promise.allSettled([...this.ownerCleanups.values()].map(fn => fn()))
      this.ownerCleanups.clear()
    })
    return this.disposing
  }

  private ensureEntry(agent: Agent): AgentSessionEntry {
    const existing = this.entries.get(agent)
    if (existing !== undefined) return existing
    const entry: AgentSessionEntry = {
      channelEpoch: undefined,
      tail: Promise.resolve(),
      disposed: false,
    }
    this.entries.set(agent, entry)
    const cleanup = agent.ctx.effect(() => async () => {
      await this.closeAgent(agent)
      this.ownerCleanups.delete(agent)
    }, 'prism-browser.session')
    this.ownerCleanups.set(agent, cleanup)
    return entry
  }

  private async closeAgent(agent: Agent): Promise<void> {
    const entry = this.entries.get(agent)
    if (entry === undefined) return
    entry.disposed = true
    const epoch = entry.channelEpoch
    entry.channelEpoch = undefined
    this.entries.delete(agent)
    if (epoch !== undefined) {
      await this.bridge.closeChannel(epoch)
    }
    await entry.tail
  }
}

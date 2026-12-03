/**
 * The `llm/stream` boundary: mark active model calls, restore the response.
 *
 * The listener wraps the resolved adapter stream once and hands every chunk
 * through the restorer; the wrapper's `AsyncLocalStorage` scope marks the
 * pulls, which is exactly where the adapter's HTTP request runs, so the
 * transport guard can tell a model call from any other request without
 * touching the request options the loop froze.
 *
 * The listener always calls `next()` exactly once: sibling `llm/stream`
 * listeners (`session-title`, `timeline`, checkpoint policy, replay) keep
 * their single dispatch.
 *
 * @module prism-privacy/llm
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { PrivacyEngine, ConfigReader } from './engine.ts'
import type { LlmCallScope } from './guard.ts'
import { StreamRestorer } from './restore.ts'

/** What the listener reads live from the volatile config. */
export interface LlmConfig {
  readonly enabled: unknown
}

/**
 * Install the `llm/stream` listener on the mounted LLM runtime.
 * @param ctx - the context carrying the LLM event faces.
 * @param engine - the shared engine.
 * @param config - the volatile config face.
 * @param read - the field reader.
 * @returns the scope the transport guard consults, plus the disposer.
 */
export function installLlmBoundary(
  engine: PrivacyEngine,
  config: LlmConfig,
  read: ConfigReader,
): { scope: LlmCallScope; mount: (ctx: Pick<Context, 'on'>) => () => void } {
  const scope = new AsyncLocalStorage<{ active: boolean }>()
  const listener = (_options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> => {
    if (read(config.enabled, true) !== true) return next()
    const restorer = new StreamRestorer(engine)
    const inner = next()[Symbol.asyncIterator]()
    return {
      [Symbol.asyncIterator]() {
        return {
          next: (): Promise<IteratorResult<StreamChunk>> =>
            scope.run({ active: true }, async () => {
              const item = await inner.next()
              if (item.done) return item
              return { done: false, value: restorer.restore(item.value) }
            }),
          return: async (): Promise<IteratorResult<StreamChunk>> => {
            const close = inner.return?.bind(inner)
            if (close === undefined) return { done: true, value: undefined }
            const item = await close()
            return item.done ? { done: true, value: undefined } : item
          },
        }
      },
    }
  }
  return {
    scope: { active: () => scope.getStore()?.active === true },
    mount: (ctx: Pick<Context, 'on'>) => ctx.on('llm/stream', listener) as () => void,
  }
}

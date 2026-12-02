/**
 * The streaming placeholder restorer.
 *
 * A placeholder the model echoes can arrive split across any number of SSE
 * chunks. The restorer buffers the shortest tail that could still complete a
 * placeholder, restores every complete token, and flushes the buffer at block
 * end, so no partial `__PV_…` ever reaches the user and no real value is
 * delayed past the block.
 *
 * Tool-call argument fragments keep their placeholders — a value that
 * contains quotes would corrupt the streaming JSON if restored mid-argument —
 * and the assembled arguments are parsed and restored wholesale at
 * `block-end`, which covers values split across any number of chunks.
 *
 * @module prism-privacy/restore
 */

import type { ContentBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import { MAX_PLACEHOLDER_LENGTH } from './vault.ts'
import type { PrivacyEngine } from './engine.ts'

/**
 * The suffixes a buffer may end with for a placeholder still to be able to
 * complete: every strict prefix of `__PV_<KIND>_<HEX>__` with partially
 * filled KIND and HEX segments. The longest such suffix is held, so a chunk
 * can split a placeholder at ANY byte — including between the two leading
 * underscores — while markdown emphasis or snake_case text that merely ends
 * in an underscore is released after at most {@link MAX_PLACEHOLDER_LENGTH}
 * characters of latency, never stalled.
 */
const PLACEHOLDER_PREFIX = /^(?:_|__|__P|__PV|__PV_|__PV_[A-Z0-9]{0,8}|__PV_[A-Z0-9]{0,8}_|__PV_[A-Z0-9]{0,8}_[0-9A-F]{0,12}|__PV_[A-Z0-9]{0,8}_[0-9A-F]{0,12}_|__PV_[A-Z0-9]{0,8}_[0-9A-F]{0,12}__)$/

/**
 * One restorer per streaming call; blocks are independent, so buffers are
 * keyed by the chunk `index`.
 */
export class StreamRestorer {
  private readonly buffers = new Map<number, string>()

  constructor(private readonly engine: PrivacyEngine) {}

  /**
   * Restore one chunk, buffering the placeholder-ambiguous tail.
   * @param chunk - the raw chunk from the adapter stream.
   * @returns the chunk with placeholders restored where unambiguous.
   */
  restore(chunk: StreamChunk): StreamChunk {
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      // Restore complete tokens first; what survives is placeholder-free
      // text, so any remaining `__PV_…` fragment is provably incomplete and
      // only that fragment is held back.
      const buffered = (this.buffers.get(chunk.index) ?? '') + chunk.text
      const restored = this.engine.restoreText(buffered)
      const [emitted, rest] = splitSafe(restored)
      this.buffers.set(chunk.index, rest)
      return emitted === chunk.text && rest.length === 0 ? chunk : { ...chunk, text: emitted }
    }
    if (chunk.type === 'tool-call-delta') {
      // Argument fragments keep their placeholders: a placeholder is ASCII and
      // JSON-safe, while restoring a value that contains quotes would corrupt
      // the streaming JSON. The block-end parse restores the arguments whole.
      return chunk
    }
    if (chunk.type === 'block-end') {
      const buffered = this.buffers.get(chunk.index)
      this.buffers.delete(chunk.index)
      if (buffered !== undefined && buffered.length > 0) {
        return { ...chunk, block: flushBlock(chunk.block, buffered, this.engine) }
      }
      const block = restoreAssembled(chunk.block, this.engine)
      return block === chunk.block ? chunk : { ...chunk, block }
    }
    return chunk
  }
}

/**
 * Split placeholder-free text into the emit-safe prefix and the held tail.
 * The tail is held only while it is still short enough to complete into a
 * placeholder; a longer `__PV_…` fragment is prose, not a token.
 * @param restored - text whose complete placeholders are already substituted.
 * @returns `[emit, hold]`; `hold` is empty unless its tail could still complete.
 */
function splitSafe(restored: string): [string, string] {
  const longest = Math.min(MAX_PLACEHOLDER_LENGTH, restored.length)
  for (let length = longest; length > 0; length--) {
    if (PLACEHOLDER_PREFIX.test(restored.slice(-length))) {
      return [restored.slice(0, -length), restored.slice(-length)]
    }
  }
  return [restored, '']
}

/** Append the held tail to an assembled text, reasoning, or tool-call block. */
function flushBlock(block: ContentBlock, tail: string, engine: PrivacyEngine): ContentBlock {
  if (block.type === 'text' || block.type === 'reasoning') {
    return { ...block, text: engine.restoreText(block.text + tail) }
  }
  if (block.type === 'tool-call') {
    return { ...block, arguments: restoreToolArguments(block.arguments, engine) }
  }
  return block
}

/** Restore an assembled block without a held tail (defensive second pass). */
function restoreAssembled(block: ContentBlock, engine: PrivacyEngine): ContentBlock {
  if (block.type === 'text' || block.type === 'reasoning') {
    return { ...block, text: engine.restoreText(block.text) }
  }
  if (block.type === 'tool-call') {
    return { ...block, arguments: restoreToolArguments(block.arguments, engine) }
  }
  return block
}

/**
 * Restore placeholders inside one tool-call arguments JSON string by parsing
 * it and restoring each string value, so a value with quotes or newlines
 * lands exactly once, correctly escaped. A malformed fragment keeps the
 * escaped-text fallback from the delta path.
 * @param arguments_ - the raw arguments JSON string.
 * @param engine - the engine supplying values.
 * @returns the restored arguments JSON string.
 */
function restoreToolArguments(arguments_: string, engine: PrivacyEngine): string {
  if (!arguments_.includes('__PV_')) return arguments_
  try {
    const parsed: unknown = JSON.parse(arguments_)
    return JSON.stringify(restoreValues(parsed, engine))
  } catch {
    return engine.restoreEscaped(arguments_)
  }
}

function restoreValues(value: unknown, engine: PrivacyEngine): unknown {
  if (typeof value === 'string') return engine.restoreText(value)
  if (Array.isArray(value)) return value.map(item => restoreValues(item, engine))
  if (value !== null && typeof value === 'object') {
    const next: Record<string, unknown> = {}
    for (const [member, item] of Object.entries(value)) next[member] = restoreValues(item, engine)
    return next
  }
  return value
}

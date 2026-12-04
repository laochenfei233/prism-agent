/**
 * The reply outbox: assistant messages of bot-bound sessions queue per chat
 * and deliver through the channel handle — text chunked by the adapter,
 * media uploaded through the adapter's `sendMedia` or degraded to a text
 * notice when the channel lacks it — serialized so replies never
 * interleave. Failures log and never clear the binding.
 *
 * @module @prism/prism-pocket/bots
 */

import type { BotChannelId, BotHandle, BotMedia } from './types.ts'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { mediaFallbackText } from './media.ts'
import type { BotReplyTarget } from './binding.ts'

/** One queued delivery: a text piece or a media item. */
type Piece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'media'; readonly media: BotMedia }

/** Where the outbox sends and how it reports failures. */
export interface BotOutboxDeps {
  /** Resolve one session's reply target, when a bot bound it. */
  readonly targetOf: (sessionId: string) => BotReplyTarget | undefined
  /** Resolve the running handle of one channel. */
  readonly handleOf: (channel: BotChannelId) => BotHandle | undefined
  /** Failure reporter. */
  readonly warn: (detail: string) => void
}

/** One chat's serialized queue. */
interface BotQueue {
  readonly channel: BotChannelId
  readonly chatId: string
  pieces: readonly Piece[]
  running: boolean
}

/** The outbox: per-chat serialized reply delivery. */
export class BotOutbox {
  private readonly queues = new Map<string, BotQueue>()
  private readonly deps: BotOutboxDeps

  /**
   * @param deps - target resolution, handle resolution, and the failure reporter.
   */
  constructor(deps: BotOutboxDeps) {
    this.deps = deps
  }

  /**
   * Queue one assistant message for its bound chat; the channel adapter
   * chunks to its own limit.
   * @param sessionId - the session the assistant spoke in.
   * @param text - the assistant message's text content; empty text is dropped.
   */
  onAssistantText(sessionId: string, text: string): void {
    if (text.trim().length === 0) return
    this.enqueue(sessionId, [{ kind: 'text', text }])
  }

  /**
   * Queue one or more media items for the session's bound chat.
   * @param sessionId - the session the items belong to.
   * @param media - the items to deliver, in order.
   */
  onAssistantMedia(sessionId: string, media: readonly BotMedia[]): void {
    if (media.length === 0) return
    this.enqueue(sessionId, media.map(item => ({ kind: 'media' as const, media: item })))
  }

  /** Queue pieces behind the chat's queue and start the drain when idle. */
  private enqueue(sessionId: string, pieces: readonly Piece[]): void {
    const target = this.deps.targetOf(sessionId)
    if (target === undefined) return
    const queue = this.queues.get(target.chatId) ?? { channel: target.channel, chatId: target.chatId, pieces: [], running: false }
    queue.pieces = [...queue.pieces, ...pieces]
    this.queues.set(target.chatId, queue)
    if (!queue.running) void this.drain(queue)
  }

  /** Drain one queue to the handle, one piece at a time. */
  private async drain(queue: BotQueue): Promise<void> {
    queue.running = true
    try {
      while (queue.pieces.length > 0) {
        const piece = queue.pieces[0]
        if (piece === undefined) return
        queue.pieces = queue.pieces.slice(1)
        const handle = this.deps.handleOf(queue.channel)
        if (handle === undefined) {
          this.deps.warn(`${queue.channel} is not running; dropped a queued reply`)
          return
        }
        if (piece.kind === 'text') await handle.send(queue.chatId, piece.text)
        else if (handle.sendMedia !== undefined) {
          try {
            await handle.sendMedia(queue.chatId, piece.media)
          } catch (cause: unknown) {
            // The channel refused the item (unsupported type or over its cap):
            // degrade to the text notice, matching a channel without sendMedia.
            this.deps.warn(cause instanceof Error ? cause.message : String(cause))
            await handle.send(queue.chatId, mediaFallbackText(piece.media))
          }
        } else await handle.send(queue.chatId, mediaFallbackText(piece.media))
      }
    } catch (cause: unknown) {
      this.deps.warn(cause instanceof Error ? cause.message : String(cause))
    } finally {
      queue.running = false
      if (queue.pieces.length === 0) this.queues.delete(queue.chatId)
    }
  }
}

/** The content block of one assistant message, narrowed structurally. */
interface ContentPart {
  readonly type?: unknown
  readonly text?: unknown
  readonly attachment?: unknown
}

/**
 * Extract the text content of one assistant message.
 * @param message - the `assistant/message` event's message value.
 * @returns the concatenated text parts, or the empty string when none.
 */
export function assistantTextOf(message: unknown): string {
  const parts = contentPartsOf(message)
  return parts
    .filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
}

/**
 * Extract the image attachments of one assistant message.
 * @param message - the `assistant/message` event's message value.
 * @returns the image attachment refs, in content order; empty when none.
 */
export function assistantImageRefsOf(message: unknown): readonly ImageAttachmentRef[] {
  return contentPartsOf(message)
    .filter((part): part is ContentPart & { readonly attachment: ImageAttachmentRef } =>
      part.type === 'image' && typeof part.attachment === 'object' && part.attachment !== null)
    .map(part => part.attachment)
}

/** The message's content parts, structurally narrowed; non-arrays yield none. */
function contentPartsOf(message: unknown): readonly ContentPart[] {
  if (typeof message !== 'object' || message === null) return []
  const content = (message as { content?: unknown }).content
  if (!Array.isArray(content)) return []
  return content.filter((part): part is ContentPart => typeof part === 'object' && part !== null)
}

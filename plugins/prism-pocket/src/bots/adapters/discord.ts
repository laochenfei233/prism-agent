/**
 * Discord bot adapter: Gateway v10 over a reconnecting WebSocket, replies
 * through the REST messages route (text JSON and multipart media). Frame
 * parsing, the identify payload, mention checks, attachment mapping, upload
 * construction, and the dispatch filter are pure and tested.
 *
 * @module @prism/prism-pocket/bots/adapters
 */

import type { BotAdapterFactory, BotInbound, BotInboundMedia, BotMedia } from '../types.ts'
import { MEDIA_MAX_BYTES } from '../media.ts'
import { chunkText } from '../shared/chunk.ts'
import { BOT_HTTP_TIMEOUT_MS, fetchBotJson, postBotJson, postBotMultipart, stringField } from '../shared/http.ts'
import { ReconnectingWs, waitForSocketReady } from '../shared/ws.ts'

/** Per-message character limit of Discord text messages. */
export const DISCORD_MESSAGE_LIMIT = 2000

/** Per-upload byte limit of Discord's default (unboosted) tier. */
export const DISCORD_MEDIA_LIMIT = 10 * 1024 * 1024

/** Gateway intents: guild messages, direct messages, message content. */
export const DISCORD_INTENTS = (1 << 9) | (1 << 12) | (1 << 15)

/** Base URL of the Discord REST API v10. */
export const DISCORD_API_BASE = 'https://discord.com/api/v10'

/** One gateway frame, narrowed to the fields the adapter reads. */
export interface DiscordFrame {
  readonly op: number
  readonly t?: string
  readonly s?: number
  readonly data?: unknown
}

/** Parse one gateway text frame; non-JSON input reads as undefined. */
export function parseDiscordFrame(text: string): DiscordFrame | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const frame = parsed as { op?: unknown; t?: unknown; s?: unknown; d?: unknown }
    if (typeof frame.op !== 'number') return undefined
    return {
      op: frame.op,
      ...(typeof frame.t === 'string' ? { t: frame.t } : {}),
      ...(typeof frame.s === 'number' ? { s: frame.s } : {}),
      ...(frame.d !== undefined ? { data: frame.d } : {}),
    }
  } catch {
    return undefined
  }
}

/** The op 2 identify payload the gateway expects after Hello. */
export function buildDiscordIdentify(botToken: string): string {
  return JSON.stringify({
    op: 2,
    d: { token: botToken, intents: DISCORD_INTENTS, shard: [0, 1] },
  })
}

/**
 * Extract the bot's own user snowflake from a gateway `READY` dispatch payload.
 * @param data - the `READY` dispatch `d`.
 * @returns the bot user id, or undefined when absent.
 */
export function readDiscordReadyUserId(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const user = (data as { user?: unknown }).user
  if (typeof user !== 'object' || user === null) return undefined
  const id = (user as { id?: unknown }).id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/**
 * Normalize one MIME content type by stripping parameters and lowercasing.
 * @param raw - the declared MIME header value.
 * @returns the normalized media type, or undefined when absent or blank.
 */
function normalizeMime(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? ''
  return base.length > 0 ? base : undefined
}

/**
 * Classify one Discord attachment MIME type into an inbound media kind.
 * @param contentType - the attachment's declared `content_type`.
 * @returns `'voice'` for `audio/*`, `'image'` for `image/*`, otherwise `'file'`.
 */
export function discordMediaKind(contentType?: string): BotInboundMedia['kind'] {
  const normalized = normalizeMime(contentType)
  if (normalized === undefined) return 'file'
  if (normalized.startsWith('audio/')) return 'voice'
  if (normalized.startsWith('image/')) return 'image'
  return 'file'
}

/**
 * Narrow Discord `MESSAGE_CREATE` attachments into lazy {@link BotInboundMedia}
 * handles. Entries without a URL or with a declared size over {@link MEDIA_MAX_BYTES}
 * are dropped.
 * @param attachments - the `d.attachments` value.
 * @returns the accepted inbound media items in original order.
 */
export function readDiscordAttachments(attachments: unknown): readonly BotInboundMedia[] {
  if (!Array.isArray(attachments)) return []
  const items: BotInboundMedia[] = []
  for (const entry of attachments) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as { url?: unknown; filename?: unknown; content_type?: unknown; size?: unknown }
    if (typeof record.url !== 'string' || record.url.length === 0) continue
    if (typeof record.size === 'number' && record.size > MEDIA_MAX_BYTES) continue
    const url = record.url
    const mime = normalizeMime(record.content_type)
    const filename = typeof record.filename === 'string' && record.filename.length > 0 ? record.filename : undefined
    items.push({
      kind: discordMediaKind(mime),
      ...(mime !== undefined ? { mime } : {}),
      ...(filename !== undefined ? { filename } : {}),
      resolve: async () => {
        const response = await fetch(url, { signal: AbortSignal.timeout(BOT_HTTP_TIMEOUT_MS) })
        if (!response.ok) throw new Error(`Discord attachment HTTP ${response.status}`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (bytes.byteLength > MEDIA_MAX_BYTES) {
          throw new Error(`Discord attachment exceeds ${MEDIA_MAX_BYTES} byte limit`)
        }
        return { bytes }
      },
    })
  }
  return items
}

/**
 * Whether a Discord `MESSAGE_CREATE` dispatch mentions the given bot user id
 * in `d.mentions`.
 * @param data - the dispatch `d`.
 * @param botUserId - the bot's own user snowflake from `READY`.
 * @returns true when `mentions` includes an entry with `id === botUserId`.
 */
export function isDiscordMentioned(data: unknown, botUserId: string): boolean {
  if (botUserId.length === 0 || typeof data !== 'object' || data === null) return false
  const mentions = (data as { mentions?: unknown }).mentions
  if (!Array.isArray(mentions)) return false
  return mentions.some(entry => typeof entry === 'object' && entry !== null && (entry as { id?: unknown }).id === botUserId)
}

/**
 * Strip a leading bot mention (`<@BOTID>` or `<@!BOTID>`) from Discord text.
 * @param text - the raw message text.
 * @param botUserId - the bot's own user snowflake; omitted or empty leaves trimmed text unchanged.
 * @returns the trimmed text with any leading mention of `botUserId` removed.
 */
export function stripDiscordLeadingMention(text: string, botUserId?: string): string {
  const trimmed = text.trim()
  if (botUserId === undefined || botUserId.length === 0) return trimmed
  const plain = `<@${botUserId}>`
  if (trimmed.startsWith(plain)) return trimmed.slice(plain.length).trim()
  const nick = `<@!${botUserId}>`
  if (trimmed.startsWith(nick)) return trimmed.slice(nick.length).trim()
  return trimmed
}

/** Multipart upload fields for one Discord channel message attachment. */
export interface DiscordMediaUpload {
  readonly url: string
  readonly fields: Readonly<Record<string, string>>
  readonly file: {
    readonly field: 'files[0]'
    readonly filename: string
    readonly mime: string
    readonly bytes: Uint8Array
  }
}

/**
 * Build the multipart request parameters for one Discord media upload.
 * @param chatId - the destination channel snowflake.
 * @param media - the outbound media item to upload.
 * @returns the target URL, `payload_json` form field, and `files[0]` part.
 * @throws when `media.bytes` exceeds {@link DISCORD_MEDIA_LIMIT}.
 */
export function buildDiscordMediaUpload(chatId: string, media: BotMedia): DiscordMediaUpload {
  if (media.bytes.byteLength > DISCORD_MEDIA_LIMIT) {
    throw new Error(`Discord media exceeds ${DISCORD_MEDIA_LIMIT} byte limit (${media.bytes.byteLength} bytes)`)
  }
  const payload = media.caption !== undefined && media.caption.length > 0 ? { content: media.caption } : {}
  return {
    url: `${DISCORD_API_BASE}/channels/${encodeURIComponent(chatId)}/messages`,
    fields: { payload_json: JSON.stringify(payload) },
    file: {
      field: 'files[0]',
      filename: media.filename,
      mime: media.mime,
      bytes: media.bytes,
    },
  }
}

/** One MESSAGE_CREATE dispatch, narrowed to the fields the adapter reads. */
export interface DiscordMessage {
  readonly chatId: string
  readonly senderId: string
  readonly messageId: string
  readonly senderName?: string
  readonly text: string
  readonly media?: readonly BotInboundMedia[]
}

/**
 * Narrow one MESSAGE_CREATE dispatch; bot-authored messages or messages with
 * neither usable text nor attachments read as undefined.
 * @param data - the dispatch `d`.
 * @param botUserId - the bot's own user snowflake for stripping a leading `<@BOTID>` mention.
 * @returns the message view, or undefined when not usable.
 */
export function readDiscordMessage(data: unknown, botUserId?: string): DiscordMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as { content?: unknown; channel_id?: unknown; id?: unknown; author?: unknown; attachments?: unknown }
  if (typeof record.channel_id !== 'string') return undefined
  if (record.content !== undefined && typeof record.content !== 'string') return undefined
  const author = typeof record.author === 'object' && record.author !== null
    ? record.author as { id?: unknown; bot?: unknown; username?: unknown }
    : undefined
  if (author?.bot === true) return undefined
  const text = stripDiscordLeadingMention(record.content ?? '', botUserId)
  const media = readDiscordAttachments(record.attachments)
  if (text.length === 0 && media.length === 0) return undefined
  const senderName = typeof author?.username === 'string' ? author.username : undefined
  // The author snowflake is the stable per-user id; the message snowflake never repeats.
  const senderId = typeof author?.id === 'string' ? author.id : ''
  const messageId = typeof record.id === 'string' ? record.id : ''
  return {
    chatId: record.channel_id,
    senderId,
    messageId,
    text,
    ...(senderName !== undefined ? { senderName } : {}),
    ...(media.length > 0 ? { media } : {}),
  }
}

/** The adapter: one managed gateway socket plus REST sends. */
export const createDiscordAdapter: BotAdapterFactory = (config, hooks) => {
  const botToken = (config as { botToken: string }).botToken
  let ws: ReconnectingWs | undefined
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined
  let lastSequence: number | null = null
  let botUserId: string | undefined

  const clearHeartbeat = (): void => {
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
  }

  const handle = (socket: ReconnectingWs, frame: DiscordFrame): void => {
    if (frame.s !== undefined) lastSequence = frame.s
    if (frame.op === 10) {
      const interval = (frame.data as { heartbeat_interval?: unknown } | undefined)?.heartbeat_interval
      socket.send(buildDiscordIdentify(botToken))
      if (typeof interval === 'number' && interval > 0) {
        clearHeartbeat()
        heartbeatTimer = setInterval(() => {
          socket.send(JSON.stringify({ op: 1, d: lastSequence }))
        }, interval)
      }
      return
    }
    if (frame.op === 0 && frame.t === 'READY') {
      botUserId = readDiscordReadyUserId(frame.data) ?? botUserId
      return
    }
    if (frame.op === 0 && frame.t === 'MESSAGE_CREATE') {
      const message = readDiscordMessage(frame.data, botUserId)
      if (message !== undefined) hooks.onInbound(message satisfies BotInbound)
    }
  }

  return {
    async start() {
      hooks.onStatus('starting')
      const gateway = stringField(await fetchBotJson(`${DISCORD_API_BASE}/gateway/bot`, {
        headers: { Authorization: `Bot ${botToken}` },
      }), 'url')
      if (gateway === undefined) throw new Error('gateway URL missing from /gateway/bot')
      ws = new ReconnectingWs(
        () => new WebSocket(gateway),
        {
          onOpen: () => {
            hooks.onStatus('online')
          },
          onMessage: (data) => {
            if (typeof data !== 'string' || ws === undefined) return
            const frame = parseDiscordFrame(data)
            if (frame !== undefined) handle(ws, frame)
          },
          onClosed: () => {
            clearHeartbeat()
          },
          onError: (detail) => {
            hooks.onStatus('error', detail)
          },
        },
      )
      ws.start()
      // READY either arrives or the credentials are wrong; wait a bounded time for it.
      await waitForSocketReady(() => lastSequence !== null, {
        channel: 'discord',
        awaited: 'gateway READY did not arrive',
      })
    },
    async stop() {
      clearHeartbeat()
      ws?.stop()
      ws = undefined
    },
    async send(chatId, text) {
      for (const piece of chunkText(text, DISCORD_MESSAGE_LIMIT)) {
        await postBotJson(`${DISCORD_API_BASE}/channels/${encodeURIComponent(chatId)}/messages`, { content: piece }, {
          Authorization: `Bot ${botToken}`,
        })
      }
    },
    async sendMedia(chatId, media) {
      const upload = buildDiscordMediaUpload(chatId, media)
      await postBotMultipart(upload.url, upload.fields, upload.file, {
        Authorization: `Bot ${botToken}`,
      })
    },
    async probe() {
      await fetchBotJson(`${DISCORD_API_BASE}/users/@me`, { headers: { Authorization: `Bot ${botToken}` } })
    },
  }
}

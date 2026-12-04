/**
 * Telegram bot adapter: long polling on `getUpdates`, replies via
 * `sendMessage`, media through `getFile` downloads and `sendPhoto`/
 * `sendDocument` multipart uploads. Private chats deliver directly; group and
 * supergroup messages deliver only when they address the bot — an `@username`
 * mention, a text mention, or a reply to the bot. The update filter, the
 * mention gate, photo selection, media mapping, and the upload body are pure
 * and tested; the loop only drives fetches.
 *
 * @module @prism/prism-pocket/bots/adapters
 */

import type { BotAdapterFactory, BotInbound, BotInboundMedia, BotMedia } from '../types.ts'
import { chunkText } from '../shared/chunk.ts'
import { BOT_HTTP_TIMEOUT_MS, fetchBotJson, postBotJson, postBotMultipart, stringField } from '../shared/http.ts'

/** Per-message character limit of the Telegram Bot API. */
export const TELEGRAM_MESSAGE_LIMIT = 4096

/** Per-caption character limit of the Telegram Bot API. */
export const TELEGRAM_CAPTION_LIMIT = 1024

/** Per-upload byte limit of `sendPhoto`. */
export const TELEGRAM_PHOTO_LIMIT = 10 * 1024 * 1024

/** Per-upload byte limit of `sendDocument`. */
export const TELEGRAM_DOCUMENT_LIMIT = 50 * 1024 * 1024

/** Per-file byte limit of the Bot API `getFile` download endpoint. */
export const TELEGRAM_FILE_DOWNLOAD_LIMIT = 20 * 1024 * 1024

/** Long-poll wait the platform holds the request open. */
export const TELEGRAM_POLL_SECONDS = 25

/**
 * Internal pacing of the poll loop: the pause after one failed poll before
 * it retries. Not a deployment knob.
 */
const POLL_ERROR_BACKOFF_MS = 5_000

/** Base URL of the Bot API for one bot token. */
export function telegramApiBase(botToken: string): string {
  return `https://api.telegram.org/bot${encodeURIComponent(botToken)}`
}

/** Base URL of the Bot API file download endpoint for one bot token. */
export function telegramFileBase(botToken: string): string {
  return `https://api.telegram.org/file/bot${encodeURIComponent(botToken)}`
}

/** The bot's own identity fields the group mention gate and the text strip need. */
export interface TelegramBotIdentity {
  /** The bot's numeric user id, stringified. */
  readonly id: string
  /** The bot's `@username`, when getMe carried one. */
  readonly username?: string
}

/**
 * Narrow one getMe response into the bot identity.
 * @param body - the parsed getMe JSON.
 * @returns the identity, or undefined when the response is not a passing result carrying a user id.
 */
export function readTelegramBotIdentity(body: unknown): TelegramBotIdentity | undefined {
  if ((body as { ok?: unknown } | undefined)?.ok !== true) return undefined
  const result = (body as { result?: unknown }).result
  if (typeof result !== 'object' || result === null) return undefined
  const record = result as { id?: unknown; username?: unknown }
  if (typeof record.id !== 'number' && typeof record.id !== 'string') return undefined
  const username = typeof record.username === 'string' && record.username.length > 0 ? record.username : undefined
  return { id: String(record.id), ...(username !== undefined ? { username } : {}) }
}

/**
 * Read the `file_path` one getFile response grants.
 * @param body - the parsed getFile JSON.
 * @returns the relative file path, or undefined when the response grants none.
 */
export function readTelegramFilePath(body: unknown): string | undefined {
  return stringField((body as { result?: unknown } | undefined)?.result, 'file_path')
}

/** One Telegram photo size entry, narrowed to what the media mapping needs. */
export interface TelegramPhotoSize {
  readonly fileId: string
  readonly fileUniqueId: string
}

/**
 * Pick the largest size of one `photo` array, by pixel area.
 * @param photo - the message's `photo` value.
 * @returns the largest usable entry, or undefined when no entry carries ids.
 */
export function pickLargestPhotoSize(photo: unknown): TelegramPhotoSize | undefined {
  if (!Array.isArray(photo)) return undefined
  let best: TelegramPhotoSize | undefined
  let bestArea = -1
  for (const entry of photo) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as { file_id?: unknown; file_unique_id?: unknown; width?: unknown; height?: unknown }
    if (typeof record.file_id !== 'string' || record.file_id.length === 0) continue
    if (typeof record.file_unique_id !== 'string' || record.file_unique_id.length === 0) continue
    const area = typeof record.width === 'number' && typeof record.height === 'number' ? record.width * record.height : 0
    if (area > bestArea) {
      bestArea = area
      best = { fileId: record.file_id, fileUniqueId: record.file_unique_id }
    }
  }
  return best
}

/**
 * Whether one text source's entity list mentions the bot: a `mention` entity
 * whose text equals `@username`, or a `text_mention` entity whose user is the
 * bot id. Bot API entity offsets and lengths are UTF-16 code units, matching
 * `String.slice`.
 */
function telegramEntitiesMentionBot(source: unknown, entities: unknown, identity: TelegramBotIdentity): boolean {
  if (typeof source !== 'string' || !Array.isArray(entities)) return false
  return entities.some((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return false
    const entity = entry as { type?: unknown; offset?: unknown; length?: unknown; user?: unknown }
    if (entity.type === 'text_mention') {
      const user = typeof entity.user === 'object' && entity.user !== null ? entity.user : undefined
      const userId = (user as { id?: unknown } | undefined)?.id
      return (typeof userId === 'number' || typeof userId === 'string') && String(userId) === identity.id
    }
    if (entity.type !== 'mention' || identity.username === undefined) return false
    if (typeof entity.offset !== 'number' || typeof entity.length !== 'number' || entity.offset < 0 || entity.length < 0) return false
    return source.slice(entity.offset, entity.offset + entity.length).toLowerCase() === `@${identity.username.toLowerCase()}`
  })
}

/**
 * Whether one message addresses the bot: a text or caption mention entity
 * naming the bot, or a reply to one of the bot's own messages.
 * @param message - the Telegram message object.
 * @param identity - the bot's own identity from getMe.
 * @returns true when the message targets the bot.
 */
export function telegramAddressesBot(message: unknown, identity: TelegramBotIdentity): boolean {
  if (typeof message !== 'object' || message === null) return false
  const record = message as { text?: unknown; caption?: unknown; entities?: unknown; caption_entities?: unknown; reply_to_message?: unknown }
  if (telegramEntitiesMentionBot(record.text, record.entities, identity)) return true
  if (telegramEntitiesMentionBot(record.caption, record.caption_entities, identity)) return true
  const reply = typeof record.reply_to_message === 'object' && record.reply_to_message !== null ? record.reply_to_message : undefined
  const replyFrom = typeof (reply as { from?: unknown } | undefined)?.from === 'object'
    ? (reply as { from?: unknown }).from as { id?: unknown } | undefined
    : undefined
  const replySenderId = replyFrom?.id
  return (typeof replySenderId === 'number' || typeof replySenderId === 'string') && String(replySenderId) === identity.id
}

/**
 * Strip a leading `@username` segment from one message text.
 * @param text - the raw message text.
 * @param username - the bot's own username; omitted or empty leaves trimmed text unchanged.
 * @returns the trimmed text with any leading mention of `username` removed, case-insensitively.
 */
export function stripTelegramLeadingMention(text: string, username?: string): string {
  const trimmed = text.trim()
  if (username === undefined || username.length === 0) return trimmed
  const marker = `@${username.toLowerCase()}`
  if (trimmed.toLowerCase().startsWith(marker)) return trimmed.slice(marker.length).trim()
  return trimmed
}

/** One Telegram file-bearing message entry, narrowed to what the media mapping needs. */
interface TelegramFileEntry {
  readonly fileId: string
  readonly fileUniqueId: string
  readonly fileSize?: number
  readonly mime?: string
  readonly filename?: string
}

/** Narrow one voice, audio, or document entry; entries without ids read as undefined. */
function narrowTelegramFileEntry(value: unknown): TelegramFileEntry | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { file_id?: unknown; file_unique_id?: unknown; file_size?: unknown; mime_type?: unknown; file_name?: unknown }
  if (typeof record.file_id !== 'string' || record.file_id.length === 0) return undefined
  if (typeof record.file_unique_id !== 'string' || record.file_unique_id.length === 0) return undefined
  return {
    fileId: record.file_id,
    fileUniqueId: record.file_unique_id,
    ...(typeof record.file_size === 'number' ? { fileSize: record.file_size } : {}),
    ...(typeof record.mime_type === 'string' && record.mime_type.length > 0 ? { mime: record.mime_type } : {}),
    ...(typeof record.file_name === 'string' && record.file_name.length > 0 ? { filename: record.file_name } : {}),
  }
}

/**
 * Build one media item's `resolve()`: getFile grants the `file_path`, then the
 * bytes download from the file endpoint under the bot's own credentials. The
 * received byte length is re-checked against the getFile download cap.
 */
function telegramFileResolver(botToken: string, fileId: string, label: string): BotInboundMedia['resolve'] {
  return async () => {
    const file = await fetchBotJson(`${telegramApiBase(botToken)}/getFile?file_id=${encodeURIComponent(fileId)}`)
    const filePath = readTelegramFilePath(file)
    if (filePath === undefined) throw new Error(`getFile did not return a file_path for the ${label}`)
    const response = await fetch(`${telegramFileBase(botToken)}/${filePath.split('/').map(encodeURIComponent).join('/')}`, {
      signal: AbortSignal.timeout(BOT_HTTP_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Telegram ${label} download HTTP ${response.status}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > TELEGRAM_FILE_DOWNLOAD_LIMIT) {
      throw new Error(`Telegram ${label} exceeds the ${TELEGRAM_FILE_DOWNLOAD_LIMIT} byte download limit`)
    }
    return { bytes }
  }
}

/**
 * Map one message's photo, voice, audio, and document entries into lazy
 * {@link BotInboundMedia} handles. The `photo` array collapses to its largest
 * size; voice and audio map to `'voice'`, documents to `'file'`. Items whose
 * declared `file_size` passes the getFile download cap are dropped here,
 * before any fetch — silently, because `onStatus` carries connection state,
 * not per-item media counts. Message types outside this set (video, sticker,
 * and friends) map to nothing.
 * @param message - the Telegram message object.
 * @param botToken - the bot token the `resolve()` downloads use.
 * @returns the accepted media items in message order.
 */
export function readTelegramMedia(message: unknown, botToken: string): readonly BotInboundMedia[] {
  if (typeof message !== 'object' || message === null) return []
  const record = message as { photo?: unknown; voice?: unknown; audio?: unknown; document?: unknown }
  const items: BotInboundMedia[] = []

  const photo = pickLargestPhotoSize(record.photo)
  if (photo !== undefined) {
    items.push({
      kind: 'image',
      mime: 'image/jpeg',
      filename: `photo-${photo.fileUniqueId}.jpg`,
      resolve: telegramFileResolver(botToken, photo.fileId, 'photo'),
    })
  }

  const voice = narrowTelegramFileEntry(record.voice)
  if (voice !== undefined && (voice.fileSize ?? 0) <= TELEGRAM_FILE_DOWNLOAD_LIMIT) {
    items.push({
      kind: 'voice',
      mime: voice.mime ?? 'audio/ogg',
      filename: voice.filename ?? `voice-${voice.fileUniqueId}.ogg`,
      resolve: telegramFileResolver(botToken, voice.fileId, 'voice'),
    })
  }
  const audio = narrowTelegramFileEntry(record.audio)
  if (audio !== undefined && (audio.fileSize ?? 0) <= TELEGRAM_FILE_DOWNLOAD_LIMIT) {
    items.push({
      kind: 'voice',
      mime: audio.mime ?? 'audio/mpeg',
      filename: audio.filename ?? `audio-${audio.fileUniqueId}.mp3`,
      resolve: telegramFileResolver(botToken, audio.fileId, 'audio'),
    })
  }
  const document = narrowTelegramFileEntry(record.document)
  if (document !== undefined && (document.fileSize ?? 0) <= TELEGRAM_FILE_DOWNLOAD_LIMIT) {
    items.push({
      kind: 'file',
      mime: document.mime ?? 'application/octet-stream',
      filename: document.filename ?? `document-${document.fileUniqueId}.bin`,
      resolve: telegramFileResolver(botToken, document.fileId, 'document'),
    })
  }
  return items
}

/** Adapter inputs for {@link readTelegramUpdate} beyond the raw update. */
export interface TelegramReadOptions {
  /**
   * The bot's own identity from getMe. Group and supergroup messages without
   * it fail closed — the mention gate cannot run — so the poll loop only
   * starts after getMe resolved.
   */
  readonly identity?: TelegramBotIdentity
  /** The bot token backing inbound media `resolve()` downloads; without it no media is mapped. */
  readonly botToken?: string
}

/** One raw Telegram update, narrowed to the fields the adapter reads. */
interface TelegramUpdate {
  readonly updateId: number
  readonly chatId: string
  readonly senderId: string
  readonly messageId: string
  readonly senderName?: string
  readonly text?: string
  readonly media?: readonly BotInboundMedia[]
}

/**
 * Narrow one getUpdates array element into the adapter's view; bot-authored,
 * channel-post, and unaddressed group updates read as undefined. Private
 * chats — and legacy updates without a chat type — always deliver; groups and
 * supergroups deliver only when they address the bot, and a leading
 * `@username` segment is stripped from the delivered text. Media messages
 * carry their user text in `caption`, which feeds the text field; a photo,
 * voice, audio, or document message with no remaining text still delivers
 * through its media.
 * @param value - one element of the `result` array.
 * @param options - the bot identity for the group gate and the token backing media downloads.
 * @returns the update view, or undefined when nothing usable remains.
 */
export function readTelegramUpdate(value: unknown, options?: TelegramReadOptions): TelegramUpdate | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const update = value as { update_id?: unknown; message?: unknown }
  if (typeof update.update_id !== 'number') return undefined
  const message = typeof update.message === 'object' && update.message !== null ? update.message : undefined
  if (message === undefined) return undefined
  const record = message as {
    chat?: unknown
    from?: unknown
    text?: unknown
    caption?: unknown
    message_id?: unknown
  }
  const chat = typeof record.chat === 'object' && record.chat !== null ? record.chat : undefined
  const id = chat === undefined ? undefined : (chat as { id?: unknown }).id
  const sender = typeof record.from === 'object' && record.from !== null
    ? record.from as { id?: unknown; first_name?: unknown; is_bot?: unknown }
    : undefined
  if (sender?.is_bot === true) return undefined

  // Private chats (and legacy updates without a chat type) deliver directly;
  // groups and supergroups only when addressed; every other chat type —
  // channels and unknown values — never delivers.
  const chatType = chat === undefined ? undefined : (chat as { type?: unknown }).type
  const identity = options?.identity
  if (chatType === 'group' || chatType === 'supergroup') {
    if (identity === undefined || !telegramAddressesBot(message, identity)) return undefined
  } else if (chatType !== undefined && chatType !== 'private') {
    return undefined
  }

  const senderName = typeof sender?.first_name === 'string' ? sender.first_name : undefined
  // from.id is the Bot API's stable user id across chats and sessions.
  const senderId = typeof sender?.id === 'number' || typeof sender?.id === 'string' ? String(sender.id) : ''
  const messageId = typeof record.message_id === 'number' ? String(record.message_id) : ''

  const rawText = typeof record.text === 'string' ? record.text : typeof record.caption === 'string' ? record.caption : ''
  const text = stripTelegramLeadingMention(rawText, identity?.username)
  const media = options?.botToken === undefined ? [] : readTelegramMedia(message, options.botToken)
  if (text.length === 0 && media.length === 0) return undefined
  return {
    updateId: update.update_id,
    chatId: String(id),
    senderId,
    messageId,
    text,
    ...(senderName !== undefined ? { senderName } : {}),
    ...(media.length > 0 ? { media } : {}),
  }
}

/** Extract the `offset` the next getUpdates call must carry. */
export function nextTelegramOffset(updates: readonly TelegramUpdate[]): number | undefined {
  const last = updates[updates.length - 1]
  return last === undefined ? undefined : last.updateId + 1
}

/** Extract the reply body of one sendMessage response; absence is an error. */
export function readTelegramSendResult(body: unknown): string {
  const ok = (body as { ok?: unknown } | undefined)?.ok
  if (ok !== true) {
    const description = stringField(body, 'description') ?? 'no description'
    throw new Error(`sendMessage rejected: ${description}`)
  }
  return stringField((body as { result?: unknown }).result, 'message_id') ?? ''
}

/** Multipart upload parameters for one Telegram media item. */
export interface TelegramMediaUpload {
  readonly url: string
  readonly fields: Readonly<Record<string, string>>
  readonly file: {
    readonly field: 'photo' | 'document'
    readonly filename: string
    readonly mime: string
    readonly bytes: Uint8Array
  }
}

/**
 * Build the multipart request parameters for one Telegram media upload:
 * images go through `sendPhoto`, everything else through `sendDocument`.
 * Captions past the platform's 1024-character cap are truncated to it.
 * @param base - the Bot API base URL for the bot token.
 * @param chatId - the destination chat id.
 * @param media - the outbound media item to upload.
 * @returns the target URL, text form fields, and the binary part.
 * @throws when `media.bytes` exceeds the sendPhoto or sendDocument upload cap.
 */
export function buildTelegramMediaUpload(base: string, chatId: string, media: BotMedia): TelegramMediaUpload {
  const isImage = media.kind === 'image'
  const limit = isImage ? TELEGRAM_PHOTO_LIMIT : TELEGRAM_DOCUMENT_LIMIT
  const label = isImage ? 'photo' : 'document'
  if (media.bytes.byteLength > limit) {
    throw new Error(`Telegram ${label} exceeds ${limit} byte limit (${media.bytes.byteLength} bytes)`)
  }
  const caption = media.caption !== undefined && media.caption.length > 0
    ? media.caption.slice(0, TELEGRAM_CAPTION_LIMIT)
    : undefined
  return {
    url: `${base}/send${isImage ? 'Photo' : 'Document'}`,
    fields: {
      chat_id: chatId,
      ...(caption !== undefined ? { caption } : {}),
    },
    file: {
      field: isImage ? 'photo' : 'document',
      filename: media.filename,
      mime: media.mime,
      bytes: media.bytes,
    },
  }
}

/** The adapter: long polling with a per-handle abort. */
export const createTelegramAdapter: BotAdapterFactory = (config, hooks) => {
  const botToken = (config as { botToken: string }).botToken
  const base = telegramApiBase(botToken)
  let abort: AbortController | undefined
  let stopped = false
  let identity: TelegramBotIdentity | undefined

  const pollOnce = async (offset: number | undefined, signal: AbortSignal | undefined): Promise<TelegramUpdate[]> => {
    const url = `${base}/getUpdates?timeout=${TELEGRAM_POLL_SECONDS}${offset !== undefined ? `&offset=${offset}` : ''}`
    const response = await fetch(url, signal === undefined ? {} : { signal })
    if (!response.ok) throw new Error(`getUpdates HTTP ${response.status}`)
    const body: unknown = await response.json().catch(() => undefined)
    if ((body as { ok?: unknown } | undefined)?.ok !== true) throw new Error('getUpdates rejected')
    const result = (body as { result?: unknown }).result
    if (!Array.isArray(result)) return []
    return result
      .map(value => readTelegramUpdate(value, { ...(identity !== undefined ? { identity } : {}), botToken }))
      .filter((update): update is TelegramUpdate => update !== undefined)
  }

  const loop = async (): Promise<void> => {
    const signal = abort?.signal
    const aborted = (): boolean => signal?.aborted === true
    let offset: number | undefined
    while (!stopped && !aborted()) {
      try {
        const updates = await pollOnce(offset, signal)
        offset = nextTelegramOffset(updates) ?? offset
        for (const update of updates) {
          const inbound: BotInbound = {
            chatId: update.chatId,
            senderId: update.senderId,
            messageId: update.messageId,
            text: update.text ?? '',
            ...(update.senderName !== undefined ? { senderName: update.senderName } : {}),
            ...(update.media !== undefined ? { media: update.media } : {}),
          }
          hooks.onInbound(inbound)
        }
      } catch (cause: unknown) {
        if (stopped || aborted()) return
        hooks.onStatus('error', cause instanceof Error ? cause.message : String(cause))
        await new Promise(resolve => setTimeout(resolve, POLL_ERROR_BACKOFF_MS))
      }
    }
  }

  return {
    async start() {
      abort = new AbortController()
      stopped = false
      hooks.onStatus('starting')
      const me = readTelegramBotIdentity(await fetchBotJson(`${base}/getMe`))
      if (me === undefined) throw new Error('getMe did not identify the bot')
      identity = me
      hooks.onStatus('online')
      void loop()
    },
    async stop() {
      stopped = true
      abort?.abort()
    },
    async send(chatId, text) {
      for (const piece of chunkText(text, TELEGRAM_MESSAGE_LIMIT)) {
        await postBotJson(`${base}/sendMessage`, { chat_id: chatId, text: piece })
      }
    },
    async sendMedia(chatId, media) {
      const upload = buildTelegramMediaUpload(base, chatId, media)
      await postBotMultipart(upload.url, upload.fields, upload.file)
    },
    async probe() {
      await fetchBotJson(`${base}/getMe`)
    },
  }
}

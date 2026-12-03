/**
 * Slack adapter: Socket Mode over a reconnecting WebSocket (envelopes are
 * acknowledged in place), replies through `chat.postMessage` and the external
 * file upload flow (`files.getUploadURLExternal` → upload → `files.completeUploadExternal`).
 * Envelope parsing, the ack body, mention checks, file mapping, upload
 * construction, and the message filter are pure and tested.
 *
 * @module @prism/prism-pocket/bots/adapters
 */

import type { BotAdapterFactory, BotInbound, BotInboundMedia, BotMedia } from '../types.ts'
import { MEDIA_MAX_BYTES } from '../media.ts'
import { chunkText } from '../shared/chunk.ts'
import { BOT_HTTP_TIMEOUT_MS, fetchBotJson, postBotJson, postBotMultipart, stringField } from '../shared/http.ts'
import { ReconnectingWs, waitForSocketReady } from '../shared/ws.ts'

/** Per-message character limit applied on sends. */
export const SLACK_MESSAGE_LIMIT = 4000

/** Per-upload byte limit enforced on Slack file uploads. */
export const SLACK_MEDIA_LIMIT = MEDIA_MAX_BYTES

/** Base URL of the Slack Web API. */
export const SLACK_API_BASE = 'https://slack.com/api'

/** One Socket Mode envelope, narrowed to the fields the adapter reads. */
export interface SlackEnvelope {
  readonly type?: string
  readonly envelopeId?: string
  readonly payload: unknown
}

/** Parse one Socket Mode text frame; non-JSON input reads as undefined. */
export function parseSlackEnvelope(text: string): SlackEnvelope | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as { type?: unknown; envelope_id?: unknown; payload?: unknown }
    return {
      ...(typeof record.type === 'string' ? { type: record.type } : {}),
      ...(typeof record.envelope_id === 'string' ? { envelopeId: record.envelope_id } : {}),
      payload: record.payload,
    }
  } catch {
    return undefined
  }
}

/** The ack body one envelope must receive. */
export function buildSlackAck(envelopeId: string): string {
  return JSON.stringify({ envelope_id: envelopeId })
}

/**
 * Normalize one MIME content type by stripping parameters and lowercasing.
 * @param raw - the declared MIME value.
 * @returns the normalized media type, or undefined when absent or blank.
 */
function normalizeMime(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? ''
  return base.length > 0 ? base : undefined
}

/**
 * Classify one Slack file MIME type into an inbound media kind.
 * @param mimetype - the file's declared `mimetype`.
 * @returns `'voice'` for `audio/*`, `'image'` for `image/*`, otherwise `'file'`.
 */
export function slackMediaKind(mimetype?: string): BotInboundMedia['kind'] {
  const normalized = normalizeMime(mimetype)
  if (normalized === undefined) return 'file'
  if (normalized.startsWith('audio/')) return 'voice'
  if (normalized.startsWith('image/')) return 'image'
  return 'file'
}

/**
 * Narrow Slack `event.files` entries into lazy {@link BotInboundMedia} handles.
 * Entries without `url_private_download` or with a declared size over
 * {@link SLACK_MEDIA_LIMIT} are dropped.
 * @param files - the `event.files` value.
 * @param botToken - the bot bearer token used by `resolve()` to download private files.
 * @returns the accepted inbound media items in original order.
 */
export function readSlackFiles(files: unknown, botToken?: string): readonly BotInboundMedia[] {
  if (!Array.isArray(files)) return []
  const items: BotInboundMedia[] = []
  for (const entry of files) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as {
      url_private_download?: unknown
      name?: unknown
      title?: unknown
      mimetype?: unknown
      size?: unknown
    }
    if (typeof record.url_private_download !== 'string' || record.url_private_download.length === 0) continue
    if (typeof record.size === 'number' && record.size > SLACK_MEDIA_LIMIT) continue
    const url = record.url_private_download
    const mime = normalizeMime(record.mimetype)
    const filename = typeof record.name === 'string' && record.name.length > 0
      ? record.name
      : typeof record.title === 'string' && record.title.length > 0
        ? record.title
        : undefined
    items.push({
      kind: slackMediaKind(mime),
      ...(mime !== undefined ? { mime } : {}),
      ...(filename !== undefined ? { filename } : {}),
      resolve: async () => {
        if (botToken === undefined || botToken.length === 0) {
          throw new Error('Slack botToken is required to download private files')
        }
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${botToken}` },
          signal: AbortSignal.timeout(BOT_HTTP_TIMEOUT_MS),
        })
        if (!response.ok) throw new Error(`Slack file download HTTP ${response.status}`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (bytes.byteLength > SLACK_MEDIA_LIMIT) {
          throw new Error(`Slack file exceeds ${SLACK_MEDIA_LIMIT} byte limit`)
        }
        return { bytes }
      },
    })
  }
  return items
}

/**
 * Extract the bot's own member id from an `events_api` payload's
 * `authorizations` array when present.
 * @param payload - the envelope payload.
 * @returns the authorized bot user id, or undefined when absent.
 */
export function readSlackPayloadBotUserId(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const authorizations = (payload as { authorizations?: unknown }).authorizations
  if (!Array.isArray(authorizations) || authorizations.length === 0) return undefined
  const first: unknown = authorizations[0]
  if (typeof first !== 'object' || first === null) return undefined
  const userId = (first as { user_id?: unknown }).user_id
  return typeof userId === 'string' && userId.length > 0 ? userId : undefined
}

/**
 * Whether a Slack message text mentions the given bot user id (`<@BOTID>` or
 * `<@BOTID|label>`).
 * @param text - the raw message text.
 * @param botUserId - the bot's own member id.
 * @returns true when `text` contains a mention of `botUserId`.
 */
export function isSlackMentioned(text: string, botUserId: string): boolean {
  if (botUserId.length === 0) return false
  return text.includes(`<@${botUserId}>`) || text.includes(`<@${botUserId}|`)
}

/**
 * Strip a leading bot mention (`<@BOTID>` or `<@BOTID|label>`) from Slack text.
 * @param text - the raw message text.
 * @param botUserId - the bot's own member id; omitted or empty leaves trimmed text unchanged.
 * @returns the trimmed text with any leading mention of `botUserId` removed.
 */
export function stripSlackLeadingMention(text: string, botUserId?: string): string {
  const trimmed = text.trim()
  if (botUserId === undefined || botUserId.length === 0) return trimmed
  const plain = `<@${botUserId}>`
  if (trimmed.startsWith(plain)) return trimmed.slice(plain.length).trim()
  const labeled = `<@${botUserId}|`
  if (trimmed.startsWith(labeled)) {
    const close = trimmed.indexOf('>', labeled.length)
    if (close !== -1) return trimmed.slice(close + 1).trim()
  }
  return trimmed
}

/** Step 1 request parameters for `files.getUploadURLExternal`. */
export interface SlackUploadInit {
  readonly url: string
  readonly body: string
}

/**
 * Build the form-urlencoded request for `files.getUploadURLExternal`.
 * @param media - the outbound media item to upload.
 * @returns the API URL and form-urlencoded body.
 * @throws when `media.bytes` exceeds {@link SLACK_MEDIA_LIMIT}.
 */
export function buildSlackUploadInit(media: BotMedia): SlackUploadInit {
  if (media.bytes.byteLength > SLACK_MEDIA_LIMIT) {
    throw new Error(`Slack media exceeds ${SLACK_MEDIA_LIMIT} byte limit (${media.bytes.byteLength} bytes)`)
  }
  const params = new URLSearchParams({
    filename: media.filename,
    length: String(media.bytes.byteLength),
  })
  return {
    url: `${SLACK_API_BASE}/files.getUploadURLExternal`,
    body: params.toString(),
  }
}

/** Parsed response of `files.getUploadURLExternal`. */
export interface SlackUploadExternalResult {
  readonly uploadUrl: string
  readonly fileId: string
}

/**
 * Narrow one `files.getUploadURLExternal` JSON response.
 * @param body - the parsed JSON response.
 * @returns the pre-signed upload URL and Slack file id.
 * @throws when `ok !== true` or required fields are missing.
 */
export function readSlackUploadExternalResult(body: unknown): SlackUploadExternalResult {
  if ((body as { ok?: unknown } | undefined)?.ok !== true) {
    const detail = stringField(body, 'error') ?? 'unknown error'
    throw new Error(`files.getUploadURLExternal rejected: ${detail}`)
  }
  const uploadUrl = stringField(body, 'upload_url')
  const fileId = stringField(body, 'file_id')
  if (uploadUrl === undefined || uploadUrl.length === 0 || fileId === undefined || fileId.length === 0) {
    throw new Error('files.getUploadURLExternal missing upload_url or file_id')
  }
  return { uploadUrl, fileId }
}

/** Step 2 multipart upload descriptor for Slack's external upload URL. */
export interface SlackMediaUploadPart {
  readonly url: string
  readonly fields: Readonly<Record<string, string>>
  readonly file: {
    readonly field: 'file'
    readonly filename: string
    readonly mime: string
    readonly bytes: Uint8Array
  }
}

/**
 * Build the multipart file upload descriptor for Slack's pre-signed upload URL.
 * @param uploadUrl - the `upload_url` returned by `files.getUploadURLExternal`.
 * @param media - the outbound media item to upload.
 * @returns the upload URL, empty form fields, and `file` binary part.
 */
export function buildSlackUploadPart(uploadUrl: string, media: BotMedia): SlackMediaUploadPart {
  return {
    url: uploadUrl,
    fields: {},
    file: {
      field: 'file',
      filename: media.filename,
      mime: media.mime,
      bytes: media.bytes,
    },
  }
}

/** Step 3 JSON completion request for `files.completeUploadExternal`. */
export interface SlackUploadComplete {
  readonly url: string
  readonly body: {
    readonly files: readonly { readonly id: string; readonly title: string }[]
    readonly channel_id: string
    readonly initial_comment?: string
  }
}

/**
 * Build the `files.completeUploadExternal` JSON request that shares an uploaded
 * file into a channel.
 * @param chatId - the destination Slack channel id.
 * @param fileId - the `file_id` returned by `files.getUploadURLExternal`.
 * @param media - the outbound media item (supplies title and optional caption).
 * @returns the API URL and JSON request body.
 */
export function buildSlackUploadComplete(chatId: string, fileId: string, media: BotMedia): SlackUploadComplete {
  return {
    url: `${SLACK_API_BASE}/files.completeUploadExternal`,
    body: {
      files: [{ id: fileId, title: media.filename }],
      channel_id: chatId,
      ...(media.caption !== undefined && media.caption.length > 0 ? { initial_comment: media.caption } : {}),
    },
  }
}

/** Options supplied to {@link readSlackMessage} for mention stripping and file downloads. */
export interface SlackReadOptions {
  readonly botToken?: string
  readonly botUserId?: string
}

/** One message event, narrowed to the fields the adapter reads. */
export interface SlackMessage {
  readonly chatId: string
  readonly senderId: string
  readonly messageId: string
  readonly senderName?: string
  readonly text: string
  readonly media?: readonly BotInboundMedia[]
}

/**
 * Narrow one `events_api` message event; bot-authored, edit, and empty events
 * without files read as undefined.
 * @param payload - the envelope payload.
 * @param options - optional bot token for private file downloads and bot user id for leading mention stripping.
 * @returns the message view, or undefined when not usable.
 */
export function readSlackMessage(payload: unknown, options?: SlackReadOptions): SlackMessage | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const event = (payload as { event?: unknown }).event
  if (typeof event !== 'object' || event === null) return undefined
  const record = event as {
    type?: unknown
    channel?: unknown
    user?: unknown
    ts?: unknown
    text?: unknown
    bot_id?: unknown
    subtype?: unknown
    files?: unknown
  }
  if (record.type !== 'message' || typeof record.channel !== 'string') return undefined
  if (record.text !== undefined && typeof record.text !== 'string') return undefined
  if (record.bot_id !== undefined) return undefined
  if (record.subtype !== undefined && record.subtype !== 'file_share') return undefined
  const botUserId = options?.botUserId ?? readSlackPayloadBotUserId(payload)
  const text = stripSlackLeadingMention(record.text ?? '', botUserId)
  const media = readSlackFiles(record.files, options?.botToken)
  if (text.length === 0 && media.length === 0) return undefined
  const senderName = typeof record.user === 'string' ? record.user : undefined
  // The member id is the stable per-user id; the event ts is unique per channel message.
  const senderId = typeof record.user === 'string' ? record.user : ''
  const messageId = typeof record.ts === 'string' ? record.ts : ''
  return {
    chatId: record.channel,
    senderId,
    messageId,
    text,
    ...(senderName !== undefined ? { senderName } : {}),
    ...(media.length > 0 ? { media } : {}),
  }
}

/** The adapter: one managed Socket Mode socket plus Web API sends. */
export const createSlackAdapter: BotAdapterFactory = (config, hooks) => {
  const { botToken, appToken } = config as { botToken: string; appToken: string }
  let ws: ReconnectingWs | undefined
  let botUserId: string | undefined

  /** Mint one Socket Mode URL; the platform issues them single-use, so every dial re-mints. */
  const mintUrl = async (): Promise<WebSocket> => {
    const connected = await fetchBotJson(`${SLACK_API_BASE}/apps.connections.open`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${appToken}` },
    })
    const url = stringField(connected, 'url')
    if (url === undefined) throw new Error('Socket Mode URL missing from apps.connections.open')
    return new WebSocket(url)
  }

  return {
    async start() {
      hooks.onStatus('starting')
      const auth = await fetchBotJson(`${SLACK_API_BASE}/auth.test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${botToken}` },
      })
      if ((auth as { ok?: unknown }).ok !== true) throw new Error('auth.test rejected')
      botUserId = stringField(auth, 'user_id')
      await mintUrl().then(socket => socket.close())
      ws = new ReconnectingWs(
        () => mintUrl(),
        {
          onOpen: () => {
            hooks.onStatus('online')
          },
          onMessage: (data) => {
            if (typeof data !== 'string' || ws === undefined) return
            const envelope = parseSlackEnvelope(data)
            if (envelope === undefined) return
            if (envelope.envelopeId !== undefined) ws.send(buildSlackAck(envelope.envelopeId))
            if (envelope.type === 'events_api') {
              const message = readSlackMessage(envelope.payload, { botToken, ...(botUserId !== undefined ? { botUserId } : {}) })
              if (message !== undefined) hooks.onInbound(message satisfies BotInbound)
            }
          },
          onClosed: () => {
            hooks.onStatus('starting', 'socket closed; reconnecting')
          },
          onError: (detail) => {
            hooks.onStatus('error', detail)
          },
        },
      )
      ws.start()
      await waitForSocketReady(() => ws?.open === true, {
        channel: 'slack',
        awaited: 'Socket Mode socket did not open',
      })
    },
    async stop() {
      ws?.stop()
      ws = undefined
    },
    async send(chatId, text) {
      for (const piece of chunkText(text, SLACK_MESSAGE_LIMIT)) {
        await postBotJson(`${SLACK_API_BASE}/chat.postMessage`, { channel: chatId, text: piece }, {
          Authorization: `Bearer ${botToken}`,
        })
      }
    },
    async sendMedia(chatId, media) {
      const init = buildSlackUploadInit(media)
      const initResult = await fetchBotJson(init.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${botToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: init.body,
      })
      const { uploadUrl, fileId } = readSlackUploadExternalResult(initResult)
      const part = buildSlackUploadPart(uploadUrl, media)
      await postBotMultipart(part.url, part.fields, part.file)
      const complete = buildSlackUploadComplete(chatId, fileId, media)
      const done = await postBotJson(complete.url, complete.body, {
        Authorization: `Bearer ${botToken}`,
      })
      if ((done as { ok?: unknown } | undefined)?.ok !== true) {
        const detail = stringField(done, 'error') ?? 'unknown error'
        throw new Error(`files.completeUploadExternal rejected: ${detail}`)
      }
    },
    async probe() {
      const result = await fetchBotJson(`${SLACK_API_BASE}/auth.test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${botToken}` },
      })
      if ((result as { ok?: unknown }).ok !== true) throw new Error('auth.test rejected')
    },
  }
}

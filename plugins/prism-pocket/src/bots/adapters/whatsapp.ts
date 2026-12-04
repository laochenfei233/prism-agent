/**
 * WhatsApp Cloud API adapter: receive rides the webhook route verified by
 * the X-Hub-Signature-256 HMAC, replies go through the Graph send API. The
 * signature check, verification handshake, payload narrow, group mention
 * filter, media upload/send bodies, and two-step media download are pure or
 * isolated and tested.
 *
 * @module @prism/prism-pocket/bots/adapters
 */

import { createHmac } from 'node:crypto'
import type { BotAdapterFactory, BotInbound, BotInboundMedia, BotMedia, WhatsappConfig } from '../types.ts'
import { chunkText } from '../shared/chunk.ts'
import { fetchBotJson, postBotJson, postBotMultipart, stringField } from '../shared/http.ts'
import { timingSafeStringEquals } from '../shared/sign.ts'

/** Per-message character limit of the Cloud API text message. */
export const WHATSAPP_MESSAGE_LIMIT = 4096

/** Graph API version pinned for the send and media routes. */
export const WHATSAPP_GRAPH_VERSION = 'v21.0'

/** Base URL of the pinned Meta Graph API version. */
export const WHATSAPP_GRAPH_BASE = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}`

/** Maximum inbound media byte size admitted before dropping the item (48 MiB). */
export const WHATSAPP_INBOUND_MEDIA_MAX_BYTES = 48 * 1024 * 1024

/** Maximum outbound image byte size accepted by the Cloud API (5 MiB). */
export const WHATSAPP_IMAGE_MAX_BYTES = 5 * 1024 * 1024

/** Maximum outbound document byte size accepted by the Cloud API (100 MiB). */
export const WHATSAPP_DOCUMENT_MAX_BYTES = 100 * 1024 * 1024

/** How long one media binary download may take before timing out. */
export const WHATSAPP_MEDIA_TIMEOUT_MS = 30_000

/**
 * Verify one webhook delivery's HMAC signature.
 * @param appSecret - the Meta app secret.
 * @param rawBody - the exact request body bytes.
 * @param header - the `X-Hub-Signature-256` header (`sha256=<hex>`).
 * @returns whether the signature matches.
 */
export function verifyWhatsappSignature(appSecret: string, rawBody: string, header: string): boolean {
  const prefix = 'sha256='
  if (!header.startsWith(prefix)) return false
  const expected = createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')
  return timingSafeStringEquals(expected, header.slice(prefix.length))
}

/**
 * Resolve one webhook verification handshake.
 * @param query - the request's query parameters.
 * @param verifyToken - the configured verify token.
 * @returns the challenge to echo, or undefined when the handshake fails.
 */
export function resolveWhatsappVerifyChallenge(
  query: Readonly<Record<string, string | undefined>>,
  verifyToken: string,
): string | undefined {
  if (query['hub.mode'] !== 'subscribe' || !timingSafeStringEquals(query['hub.verify_token'] ?? '', verifyToken)) return undefined
  const challenge = query['hub.challenge']
  return challenge !== undefined && challenge.length > 0 ? challenge : undefined
}

/** One parsed inbound WhatsApp media reference (`image`, `document`, `audio`, `sticker`). */
export interface WhatsappInboundMedia {
  readonly kind: BotInboundMedia['kind']
  readonly mediaId: string
  readonly mime?: string
  readonly filename?: string
  readonly size?: number
}

/** One inbound webhook message, narrowed to the fields the adapter reads. */
export interface WhatsappMessage {
  readonly from: string
  /** The WhatsApp message id (`wamid.…`), stable per delivery. */
  readonly id: string
  readonly text: string
  /** Resolved group chat id when the delivery carries group metadata. */
  readonly chatId?: string
  /** Resolved sender identity when distinct from `from` (e.g. group participant). */
  readonly senderId?: string
  /** True when the message arrived in a group; omitted for direct messages. */
  readonly group?: boolean
  /** Mentioned JIDs declared on the message; omitted when empty. */
  readonly mentioned?: readonly string[]
  /** Parsed inbound media reference; omitted when the message carries none. */
  readonly media?: WhatsappInboundMedia
}

/** Optional bot-identity hints for filtering WhatsApp group mentions. */
export interface ReadWhatsappMessagesOptions {
  /** The bot's WhatsApp phone number (`wa_id`) or JID. */
  readonly botNumber?: string
  /** The configured `phoneNumberId`, matched alongside webhook `metadata`. */
  readonly phoneNumberId?: string
}

/**
 * Normalize one WhatsApp JID or formatted phone number to bare digits.
 * Strips `@domain` and `:device` suffixes before removing non-digit characters.
 * @param jidOrPhone - a JID (`16505551111:0@s.whatsapp.net`) or phone string (`+1 650-555-1111`).
 * @returns the digit-only identifier, or `''` when none exist.
 */
export function normalizeWhatsappJid(jidOrPhone: string): string {
  const beforeAt = jidOrPhone.split('@')[0] ?? ''
  const beforeDevice = beforeAt.split(':')[0] ?? ''
  return beforeDevice.replace(/\D+/gu, '')
}

/**
 * Whether a WhatsApp identifier denotes a group JID (carries a `-` group suffix
 * or ends with `@g.us`).
 * @param jid - the identifier to inspect.
 * @returns whether it identifies a group conversation.
 */
export function isWhatsappGroupJid(jid: string): boolean {
  return jid.endsWith('@g.us') || jid.includes('-')
}

/** Read a non-empty string field from an unknown record. */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** Extract string JID entries from a mention array (strings or `{ jid | wa_id | id }` objects). */
function readMentionList(raw: unknown, out: string[], seen: Set<string>): void {
  if (!Array.isArray(raw)) return
  for (const item of raw) {
    let value: string | undefined
    if (typeof item === 'string') {
      value = nonEmptyString(item)
    } else if (typeof item === 'object' && item !== null) {
      const record = item as { jid?: unknown; wa_id?: unknown; id?: unknown }
      value = nonEmptyString(record.jid) ?? nonEmptyString(record.wa_id) ?? nonEmptyString(record.id)
    }
    if (value !== undefined && !seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
}

/**
 * Extract all declared mention JIDs from one WhatsApp message object,
 * supporting both Cloud API `context.mentions` / `mentioned` shapes and
 * bridge/proto `mentionedJid` shapes.
 * @param message - one element of `value.messages`.
 * @returns deduplicated mention JIDs in declaration order.
 */
export function extractWhatsappMentions(message: unknown): readonly string[] {
  if (typeof message !== 'object' || message === null) return []
  const record = message as Record<string, unknown>
  const out: string[] = []
  const seen = new Set<string>()
  readMentionList(record.mentioned, out, seen)
  readMentionList(record.mentions, out, seen)
  readMentionList(record.mentioned_jids, out, seen)
  readMentionList(record.mentionedJid, out, seen)
  const context = typeof record.context === 'object' && record.context !== null
    ? record.context as Record<string, unknown>
    : undefined
  if (context !== undefined) {
    readMentionList(context.mentioned, out, seen)
    readMentionList(context.mentions, out, seen)
    readMentionList(context.mentioned_jids, out, seen)
    readMentionList(context.mentionedJid, out, seen)
  }
  for (const key of ['text', 'image', 'document', 'audio', 'sticker'] as const) {
    const nested = typeof record[key] === 'object' && record[key] !== null
      ? record[key] as Record<string, unknown>
      : undefined
    if (nested === undefined) continue
    readMentionList(nested.mentioned, out, seen)
    readMentionList(nested.mentions, out, seen)
    const nestedContext = typeof nested.context === 'object' && nested.context !== null
      ? nested.context as Record<string, unknown>
      : undefined
    if (nestedContext !== undefined) {
      readMentionList(nestedContext.mentions, out, seen)
      readMentionList(nestedContext.mentioned, out, seen)
      readMentionList(nestedContext.mentionedJid, out, seen)
    }
  }
  const extended = typeof record.extendedTextMessage === 'object' && record.extendedTextMessage !== null
    ? record.extendedTextMessage as { contextInfo?: unknown }
    : undefined
  const contextInfo = typeof extended?.contextInfo === 'object' && extended.contextInfo !== null
    ? extended.contextInfo as { mentionedJid?: unknown }
    : undefined
  readMentionList(contextInfo?.mentionedJid, out, seen)
  return out
}

/**
 * Determine whether any mentioned JID refers to one of the bot's WhatsApp
 * numbers (comparing normalized digit sequences).
 * @param mentioned - the extracted mention JIDs from the inbound message.
 * @param botNumbers - candidate bot phone numbers / JIDs (`phoneNumberId` / `display_phone_number`).
 * @returns true when at least one mention matches a bot number.
 */
export function isWhatsappBotMentioned(mentioned: readonly string[], botNumbers: readonly string[]): boolean {
  if (mentioned.length === 0 || botNumbers.length === 0) return false
  const targets = new Set(botNumbers.map(normalizeWhatsappJid).filter(value => value.length > 0))
  if (targets.size === 0) return false
  return mentioned.some(jid => targets.has(normalizeWhatsappJid(jid)))
}

/**
 * Strip `@<botNumber>` mention segments from one group message's text before
 * delivery, preserving the rest of the message and its line breaks.
 * @param text - the raw message or caption text.
 * @param botNumbers - candidate bot phone numbers / JIDs to strip.
 * @returns the cleaned, trimmed text.
 */
export function stripWhatsappMention(text: string, botNumbers: readonly string[]): string {
  const unique = [...new Set(botNumbers.map(normalizeWhatsappJid).filter(value => value.length > 0))]
  let cleaned = text
  for (const digits of unique) {
    const flexibleDigits = digits.split('').join('[\\s-]*')
    const pattern = new RegExp(
      `(^|\\s)@\\+?${flexibleDigits}(?:(?::\\d+)?@[^\\s,:：]+)?[\\u200b\\u200e\\u200f]*(?=$|\\s|[,:：.!?])`,
      'gu',
    )
    cleaned = cleaned.replace(pattern, '$1')
  }
  return cleaned.replace(/[ \t]{2,}/gu, ' ').trim()
}

/** Detect whether one message carries group JID or group metadata. */
function detectWhatsappGroup(
  record: Record<string, unknown>,
  value?: Record<string, unknown>,
): { readonly group: boolean; readonly groupId?: string } {
  const directGroupId = nonEmptyString(record.group_id)
  if (directGroupId !== undefined) return { group: true, groupId: directGroupId }
  if (record.group === true) return { group: true }
  if (typeof record.group === 'object' && record.group !== null) {
    const groupObj = record.group as { id?: unknown; jid?: unknown }
    const id = nonEmptyString(groupObj.id) ?? nonEmptyString(groupObj.jid)
    return { group: true, ...(id !== undefined ? { groupId: id } : {}) }
  }
  const context = typeof record.context === 'object' && record.context !== null
    ? record.context as { group_id?: unknown }
    : undefined
  const contextGroupId = nonEmptyString(context?.group_id)
  if (contextGroupId !== undefined) return { group: true, groupId: contextGroupId }
  if (value !== undefined) {
    if (value.group === true) return { group: true }
    if (typeof value.group === 'object' && value.group !== null) {
      const groupObj = value.group as { id?: unknown; jid?: unknown }
      const id = nonEmptyString(groupObj.id) ?? nonEmptyString(groupObj.jid)
      return { group: true, ...(id !== undefined ? { groupId: id } : {}) }
    }
    const metadata = typeof value.metadata === 'object' && value.metadata !== null
      ? value.metadata as { group_id?: unknown }
      : undefined
    const metaGroupId = nonEmptyString(metadata?.group_id)
    if (metaGroupId !== undefined) return { group: true, groupId: metaGroupId }
  }
  if (typeof record.from === 'string' && isWhatsappGroupJid(record.from)) {
    return { group: true, groupId: record.from }
  }
  return { group: false }
}

/** Supported inbound WhatsApp media types and their normalized kinds. */
const WHATSAPP_MEDIA_KEYS = ['image', 'document', 'audio', 'sticker'] as const
type WhatsappMediaKey = (typeof WHATSAPP_MEDIA_KEYS)[number]

/** Default MIME per WhatsApp media key when `mime_type` is omitted. */
const WHATSAPP_DEFAULT_MIME: Readonly<Record<WhatsappMediaKey, string | undefined>> = {
  image: 'image/jpeg',
  audio: 'audio/ogg',
  sticker: 'image/webp',
  document: undefined,
}

/**
 * Parse one inbound WhatsApp media payload (`image`, `document`, `audio`, `sticker`).
 * Audio maps to `'voice'`, image maps to `'image'`, and document/sticker map to `'file'`.
 * Items whose declared `file_size`/`size` exceeds {@link WHATSAPP_INBOUND_MEDIA_MAX_BYTES}
 * (48 MiB) are dropped.
 * @param record - one element of `value.messages`.
 * @returns the parsed media item (when usable) and any caption carried on it.
 */
export function readWhatsappMedia(
  record: Readonly<Record<string, unknown>>,
): { readonly media?: WhatsappInboundMedia; readonly caption?: string } {
  const declaredType = typeof record.type === 'string' ? record.type.toLowerCase() : undefined
  let mediaKey: WhatsappMediaKey | undefined
  if (declaredType !== undefined) {
    if (WHATSAPP_MEDIA_KEYS.includes(declaredType as WhatsappMediaKey)) {
      mediaKey = declaredType as WhatsappMediaKey
    } else {
      return {}
    }
  } else {
    mediaKey = WHATSAPP_MEDIA_KEYS.find(key => typeof record[key] === 'object' && record[key] !== null)
  }
  if (mediaKey === undefined) return {}
  const rawPayload = record[mediaKey]
  if (typeof rawPayload !== 'object' || rawPayload === null) return {}
  const payload = rawPayload as {
    id?: unknown
    mime_type?: unknown
    filename?: unknown
    caption?: unknown
    file_size?: unknown
    size?: unknown
  }
  const caption = typeof payload.caption === 'string' ? payload.caption : undefined
  const mediaId = nonEmptyString(payload.id)
  if (mediaId === undefined) return caption !== undefined ? { caption } : {}
  const size = typeof payload.file_size === 'number'
    ? payload.file_size
    : typeof payload.size === 'number'
      ? payload.size
      : undefined
  // 48 MiB gate: drop oversized items at parse time rather than queuing doomed downloads.
  if (size !== undefined && (!Number.isFinite(size) || size < 0 || size > WHATSAPP_INBOUND_MEDIA_MAX_BYTES)) {
    return caption !== undefined ? { caption } : {}
  }
  const kind: BotInboundMedia['kind'] = mediaKey === 'audio' ? 'voice' : mediaKey === 'image' ? 'image' : 'file'
  const rawMime = typeof payload.mime_type === 'string' ? payload.mime_type.split(';')[0]?.trim().toLowerCase() : undefined
  const mime = rawMime !== undefined && rawMime.length > 0 ? rawMime : WHATSAPP_DEFAULT_MIME[mediaKey]
  const filename = nonEmptyString(payload.filename)
  return {
    media: {
      kind,
      mediaId,
      ...(mime !== undefined ? { mime } : {}),
      ...(filename !== undefined ? { filename } : {}),
      ...(size !== undefined ? { size } : {}),
    },
    ...(caption !== undefined ? { caption } : {}),
  }
}

/**
 * Narrow one webhook delivery body into usable text and media messages;
 * statuses and unsupported events are skipped. Group messages are admitted
 * only when the bot's number appears in the message's mentions, and the `@`
 * mention segment is stripped before returning.
 * @param body - the parsed webhook body.
 * @param options - optional bot number / `phoneNumberId` for group mention filtering.
 * @returns every admitted message in the delivery.
 */
export function readWhatsappMessages(body: unknown, options?: ReadWhatsappMessagesOptions): readonly WhatsappMessage[] {
  if (typeof body !== 'object' || body === null) return []
  const entry = (body as { entry?: unknown }).entry
  if (!Array.isArray(entry)) return []
  const messages: WhatsappMessage[] = []
  for (const item of entry) {
    const changes = (item as { changes?: unknown } | undefined)?.changes
    if (!Array.isArray(changes)) continue
    for (const change of changes) {
      const value = (change as { value?: unknown } | undefined)?.value
      if (typeof value !== 'object' || value === null) continue
      const valueObj = value as Record<string, unknown>
      const list = valueObj.messages
      if (!Array.isArray(list)) continue
      const metadata = typeof valueObj.metadata === 'object' && valueObj.metadata !== null
        ? valueObj.metadata as { display_phone_number?: unknown; phone_number_id?: unknown }
        : undefined
      const botNumbers = [
        options?.botNumber,
        options?.phoneNumberId,
        nonEmptyString(metadata?.display_phone_number),
        nonEmptyString(metadata?.phone_number_id),
      ].filter((value): value is string => value !== undefined && value.length > 0)
      for (const message of list) {
        if (typeof message !== 'object' || message === null) continue
        const record = message as Record<string, unknown>
        if (typeof record.from !== 'string' || record.from.length === 0) continue
        const groupInfo = detectWhatsappGroup(record, valueObj)
        const mentioned = extractWhatsappMentions(record)
        if (groupInfo.group && !isWhatsappBotMentioned(mentioned, botNumbers)) continue
        const { media, caption } = readWhatsappMedia(record)
        const textObj = typeof record.text === 'object' && record.text !== null
          ? record.text as { body?: unknown }
          : undefined
        const rawText = typeof textObj?.body === 'string' ? textObj.body : caption ?? ''
        const text = groupInfo.group ? stripWhatsappMention(rawText, botNumbers) : rawText.trim()
        if (text.length === 0 && media === undefined) continue
        const id = typeof record.id === 'string' ? record.id : ''
        if (groupInfo.group) {
          const chatId = groupInfo.groupId ?? record.from
          const participant = nonEmptyString(record.participant) ?? nonEmptyString(record.author)
          const senderId = participant ?? record.from
          messages.push({
            from: record.from,
            id,
            text,
            chatId,
            senderId,
            group: true,
            mentioned,
            ...(media !== undefined ? { media } : {}),
          })
        } else {
          messages.push({
            from: record.from,
            id,
            text,
            ...(mentioned.length > 0 ? { mentioned } : {}),
            ...(media !== undefined ? { media } : {}),
          })
        }
      }
    }
  }
  return messages
}

/** Build the Graph API media metadata lookup URL (`GET /{graph}/{mediaId}`). */
export function whatsappMediaInfoUrl(mediaId: string): string {
  return `${WHATSAPP_GRAPH_BASE}/${encodeURIComponent(mediaId)}`
}

/** Build the Graph API media upload URL (`POST /{graph}/{phoneNumberId}/media`). */
export function whatsappMediaUploadUrl(phoneNumberId: string): string {
  return `${WHATSAPP_GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}/media`
}

/** Build the Graph API messages send URL (`POST /{graph}/{phoneNumberId}/messages`). */
export function whatsappMessagesUrl(phoneNumberId: string): string {
  return `${WHATSAPP_GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}/messages`
}

/**
 * Two-step download of one WhatsApp inbound media item:
 * 1. `GET /{graph}/{mediaId}` with `Bearer <accessToken>` to resolve the signed media `url`.
 * 2. `GET <url>` with `Bearer <accessToken>` to download the binary bytes.
 * Enforces {@link WHATSAPP_INBOUND_MEDIA_MAX_BYTES} (48 MiB) on metadata, response headers,
 * and downloaded bytes.
 * @param accessToken - the Cloud API access token.
 * @param mediaId - the inbound media id.
 * @returns the downloaded bytes and declared MIME type, when present.
 * @throws when either step fails, the payload is empty, or the item exceeds 48 MiB.
 */
export async function downloadWhatsappMedia(
  accessToken: string,
  mediaId: string,
): Promise<{ readonly bytes: Uint8Array; readonly mime?: string }> {
  const authHeader = { Authorization: `Bearer ${accessToken}` }
  const meta = await fetchBotJson(whatsappMediaInfoUrl(mediaId), { headers: authHeader })
  const metaSize = typeof meta === 'object' && meta !== null ? (meta as { file_size?: unknown }).file_size : undefined
  if (typeof metaSize === 'number' && metaSize > WHATSAPP_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`WhatsApp media exceeds ${WHATSAPP_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  const url = stringField(meta, 'url')
  if (url === undefined || !url.startsWith('https://')) {
    throw new Error('media url missing from WhatsApp Graph API response')
  }
  const metaMime = stringField(meta, 'mime_type')?.split(';')[0]?.trim().toLowerCase()
  const response = await fetch(url, {
    headers: authHeader,
    signal: AbortSignal.timeout(WHATSAPP_MEDIA_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`WhatsApp media download failed: HTTP ${response.status}`)
  const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(declared) && declared > WHATSAPP_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`WhatsApp media exceeds ${WHATSAPP_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0) throw new Error('WhatsApp media download returned empty payload')
  if (bytes.byteLength > WHATSAPP_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`WhatsApp media exceeds ${WHATSAPP_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  const responseMime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  const mime = metaMime !== undefined && metaMime.length > 0
    ? metaMime
    : responseMime !== undefined && responseMime.length > 0
      ? responseMime
      : undefined
  return { bytes, ...(mime !== undefined ? { mime } : {}) }
}

/**
 * Wrap one parsed {@link WhatsappInboundMedia} into a lazy {@link BotInboundMedia}
 * whose bytes are downloaded only after chat authority passes.
 * @param media - the parsed media descriptor from {@link readWhatsappMessages}.
 * @param accessToken - the Cloud API access token.
 * @returns the lazy inbound media handle.
 */
export function whatsappInboundMedia(media: WhatsappInboundMedia, accessToken: string): BotInboundMedia {
  return {
    kind: media.kind,
    ...(media.mime !== undefined ? { mime: media.mime } : {}),
    ...(media.filename !== undefined ? { filename: media.filename } : {}),
    resolve: async () => {
      const { bytes } = await downloadWhatsappMedia(accessToken, media.mediaId)
      return { bytes }
    },
  }
}

/**
 * Convert one parsed {@link WhatsappMessage} into a normalized {@link BotInbound}
 * with lazy two-step media resolution.
 * @param message - the parsed webhook message.
 * @param accessToken - the Cloud API access token.
 * @returns the normalized inbound message.
 */
export function toWhatsappInbound(message: WhatsappMessage, accessToken: string): BotInbound {
  return {
    chatId: message.chatId ?? message.from,
    senderId: message.senderId ?? message.from,
    messageId: message.id,
    text: message.text,
    ...(message.media !== undefined ? { media: [whatsappInboundMedia(message.media, accessToken)] } : {}),
  }
}

/**
 * Validate one outbound {@link BotMedia} item against WhatsApp Cloud API limits:
 * images up to 5 MiB, documents up to 100 MiB.
 * @param media - the outbound media item.
 * @throws when empty or over the per-kind byte limit.
 */
export function assertWhatsappMediaSize(media: Pick<BotMedia, 'kind' | 'bytes'>): void {
  if (media.bytes.byteLength === 0) throw new Error('WhatsApp media upload refuses empty payload')
  if (media.kind === 'image' && media.bytes.byteLength > WHATSAPP_IMAGE_MAX_BYTES) {
    throw new Error(`WhatsApp image exceeds ${WHATSAPP_IMAGE_MAX_BYTES} byte limit`)
  }
  if (media.kind === 'file' && media.bytes.byteLength > WHATSAPP_DOCUMENT_MAX_BYTES) {
    throw new Error(`WhatsApp document exceeds ${WHATSAPP_DOCUMENT_MAX_BYTES} byte limit`)
  }
}

/** Build the multipart text fields for `POST /{phoneNumberId}/media`. */
export function buildWhatsappMediaUploadFields(mime: string): Readonly<Record<string, string>> {
  return { messaging_product: 'whatsapp', type: mime }
}

/**
 * Build the `POST /{phoneNumberId}/messages` body for one uploaded media item.
 * Images send `{ type: 'image', image: { id, caption? } }` (Meta Graph API v21.0
 * rejects `filename` on `image`), and files send
 * `{ type: 'document', document: { id, filename, caption? } }`.
 * @param chatId - recipient phone number or group id (`to`).
 * @param media - the outbound media descriptor.
 * @param mediaId - the `id` returned by `POST /{phoneNumberId}/media`.
 * @returns the JSON message body.
 */
export function buildWhatsappMediaSendBody(
  chatId: string,
  media: Pick<BotMedia, 'kind' | 'filename' | 'caption'>,
  mediaId: string,
): unknown {
  const caption = media.caption?.trim()
  const captionField = caption !== undefined && caption.length > 0 ? { caption } : {}
  if (media.kind === 'image') {
    return {
      messaging_product: 'whatsapp',
      to: chatId,
      type: 'image',
      image: { id: mediaId, ...captionField },
    }
  }
  return {
    messaging_product: 'whatsapp',
    to: chatId,
    type: 'document',
    document: { id: mediaId, filename: media.filename, ...captionField },
  }
}

/** The adapter: webhook-only receive plus the Graph text and media sends. */
export const createWhatsappAdapter: BotAdapterFactory = (config, hooks) => {
  const fields = config as WhatsappConfig
  return {
    async start() {
      // Callback channels are online once configured; the route delivers inbound messages.
      hooks.onStatus('starting')
      hooks.onStatus('online')
    },
    async stop() { /* No connection to close; the route owns receive. */ },
    async send(chatId, text) {
      for (const piece of chunkText(text, WHATSAPP_MESSAGE_LIMIT)) {
        await postBotJson(
          whatsappMessagesUrl(fields.phoneNumberId),
          { messaging_product: 'whatsapp', to: chatId, type: 'text', text: { body: piece } },
          { Authorization: `Bearer ${fields.accessToken}` },
        )
      }
    },
    async sendMedia(chatId, media) {
      assertWhatsappMediaSize(media)
      const authHeader = { Authorization: `Bearer ${fields.accessToken}` }
      const uploaded = await postBotMultipart(
        whatsappMediaUploadUrl(fields.phoneNumberId),
        buildWhatsappMediaUploadFields(media.mime),
        { field: 'file', filename: media.filename, mime: media.mime, bytes: media.bytes },
        authHeader,
      )
      const mediaId = stringField(uploaded, 'id')
      if (mediaId === undefined) throw new Error('media id missing from WhatsApp /media response')
      await postBotJson(
        whatsappMessagesUrl(fields.phoneNumberId),
        buildWhatsappMediaSendBody(chatId, media, mediaId),
        authHeader,
      )
    },
    async probe() {
      // The cheapest credential check is a phone-number read through the Graph API.
      await fetch(`${WHATSAPP_GRAPH_BASE}/${encodeURIComponent(fields.phoneNumberId)}?access_token=${encodeURIComponent(fields.accessToken)}`)
        .then(async response => {
          if (!response.ok) throw new Error(`phone number read failed: HTTP ${response.status}`)
          return await response.json()
        })
    },
  }
}

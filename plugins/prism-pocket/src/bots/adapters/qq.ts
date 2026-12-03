/**
 * QQ open-platform adapter: the WebSocket gateway over a reconnecting
 * socket, replies through the v2 message routes with passive `msg_id`
 * correlation. Token minting, the identify payload, dispatch parsing,
 * attachment narrowing, and the send bodies are pure and tested.
 *
 * @module @prism/prism-pocket/bots/adapters
 */

import type { BotAdapterFactory, BotInbound, BotInboundMedia, BotMedia } from '../types.ts'
import { chunkText } from '../shared/chunk.ts'
import { fetchBotJson, postBotJson, stringField } from '../shared/http.ts'
import { ReconnectingWs, waitForSocketReady } from '../shared/ws.ts'

/** Per-message character limit applied on sends. */
export const QQ_MESSAGE_LIMIT = 1000

/** Gateway intents: group and C2C message events. */
export const QQ_INTENTS_GROUP_AND_C2C = 1 << 25

/** The access-token API. */
export const QQ_TOKEN_API = 'https://bots.qq.com/app/getAppAccessToken'

/** The REST API base. */
export const QQ_API_BASE = 'https://api.sgroup.qq.com'

/** Maximum inbound attachment byte size admitted before dropping the item. */
export const QQ_INBOUND_MEDIA_MAX_BYTES = 48 * 1024 * 1024

/** Maximum outbound image byte size accepted by QQ OpenAPI v2 `/files` (`file_type=1`). */
export const QQ_IMAGE_MAX_BYTES = 10 * 1024 * 1024

/** How long one attachment download may take before timing out. */
export const QQ_MEDIA_TIMEOUT_MS = 30_000

/** QQ OpenAPI v2 `/files` `file_type` value for images (`4` = file is not open). */
export const QQ_FILE_TYPE_IMAGE = 1

/** QQ OpenAPI v2 `msg_type` value for rich-media replies carrying `media.file_info`. */
export const QQ_MSG_TYPE_MEDIA = 7

/** One gateway frame, narrowed to the fields the adapter reads. */
export interface QqFrame {
  readonly op: number
  readonly t?: string
  readonly s?: number
  readonly data?: unknown
}

/** Parse one gateway text frame; non-JSON input reads as undefined. */
export function parseQqFrame(text: string): QqFrame | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as { op?: unknown; t?: unknown; s?: unknown; d?: unknown }
    if (typeof record.op !== 'number') return undefined
    return {
      op: record.op,
      ...(typeof record.t === 'string' ? { t: record.t } : {}),
      ...(typeof record.s === 'number' ? { s: record.s } : {}),
      ...(record.d !== undefined ? { data: record.d } : {}),
    }
  } catch {
    return undefined
  }
}

/** The op 2 identify payload; the token carries the `QQBot ` prefix. */
export function buildQqIdentify(accessToken: string): string {
  return JSON.stringify({
    op: 2,
    d: { token: `QQBot ${accessToken}`, intents: QQ_INTENTS_GROUP_AND_C2C, shard: [0, 1] },
  })
}

/** One parsed inbound QQ attachment that carries a downloadable HTTPS URL. */
export interface QqAttachment {
  readonly kind: BotInboundMedia['kind']
  readonly url: string
  readonly mime?: string
  readonly filename?: string
  readonly size?: number
}

/** Result of narrowing a dispatch's `attachments` array. */
export interface QqAttachmentParseResult {
  readonly attachments: readonly QqAttachment[]
  /** Number of unsupported, URL-less, or oversized attachments discarded. */
  readonly dropped: number
}

/** Normalize an attachment URL; only HTTPS (or protocol-relative `//`) URLs are accepted. */
function normalizeQqAttachmentUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  if (!normalized.startsWith('https://')) return undefined
  try {
    const parsed = new URL(normalized)
    return parsed.protocol === 'https:' && parsed.hostname.length > 0 ? parsed.href : undefined
  } catch {
    return undefined
  }
}

/**
 * Narrow one dispatch's `attachments` array according to QQ OpenAPI v2 capabilities.
 *
 * Supported inbound attachment types are images (`image/*`), voice (`voice` / `audio/*`),
 * and downloadable files/videos (`file`, `application/*`, `text/*`, `video/*`).
 * QQ official bots do not receive downloadable URLs for market stickers, ark/mini-program
 * cards, red packets, or restricted group files; those items and any attachment over
 * {@link QQ_INBOUND_MEDIA_MAX_BYTES} are dropped and counted in `dropped`.
 * @param raw - the dispatch's `attachments` field.
 * @returns usable attachments and the count of dropped entries.
 */
export function readQqAttachments(raw: unknown): QqAttachmentParseResult {
  if (!Array.isArray(raw)) return { attachments: [], dropped: 0 }
  const attachments: QqAttachment[] = []
  let dropped = 0
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      dropped += 1
      continue
    }
    const record = item as { url?: unknown; content_type?: unknown; filename?: unknown; size?: unknown }
    const url = normalizeQqAttachmentUrl(record.url)
    if (url === undefined) {
      dropped += 1
      continue
    }
    const size = typeof record.size === 'number' ? record.size : undefined
    if (size !== undefined && (!Number.isFinite(size) || size < 0 || size > QQ_INBOUND_MEDIA_MAX_BYTES)) {
      dropped += 1
      continue
    }
    const rawType = typeof record.content_type === 'string' ? record.content_type.split(';')[0]?.trim().toLowerCase() ?? '' : ''
    let kind: BotInboundMedia['kind'] | undefined
    let mime: string | undefined
    if (rawType.startsWith('image/')) {
      kind = 'image'
      mime = rawType
    } else if (rawType === 'voice' || rawType.startsWith('audio/')) {
      kind = 'voice'
      mime = rawType === 'voice' ? 'audio/silk' : rawType
    } else if (rawType === 'file' || rawType.startsWith('application/') || rawType.startsWith('text/') || rawType.startsWith('video/')) {
      kind = 'file'
      mime = rawType === 'file' ? undefined : rawType
    }
    if (kind === undefined) {
      // Platform-unsupported or non-media attachment types (e.g. market stickers, ark cards) are discarded.
      dropped += 1
      continue
    }
    const filename = typeof record.filename === 'string' && record.filename.trim().length > 0 ? record.filename.trim() : undefined
    attachments.push({
      kind,
      url,
      ...(mime !== undefined ? { mime } : {}),
      ...(filename !== undefined ? { filename } : {}),
      ...(size !== undefined ? { size } : {}),
    })
  }
  return { attachments, dropped }
}

/** One inbound C2C or group message, narrowed to the fields the adapter reads. */
export interface QqMessage {
  readonly chatId: string
  readonly senderId: string
  readonly text: string
  readonly msgId: string
  readonly group: boolean
  /** Usable inbound attachments; omitted when the message carries none. */
  readonly attachments?: readonly QqAttachment[]
  /** Count of unsupported, URL-less, or oversized attachments dropped; omitted when zero. */
  readonly droppedAttachments?: number
}

/**
 * Narrow one C2C_MESSAGE_CREATE or GROUP_AT_MESSAGE_CREATE dispatch; group
 * messages must address the bot, which the platform guarantees by only
 * dispatching @-mentions. Media-only messages with at least one usable
 * attachment are admitted with empty text.
 * @param type - the dispatch event type.
 * @param data - the dispatch `d`.
 * @returns the message view, or undefined when not usable.
 */
export function readQqMessage(type: string, data: unknown): QqMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as { content?: unknown; id?: unknown; author?: unknown; group_openid?: unknown; attachments?: unknown }
  const group = type === 'GROUP_AT_MESSAGE_CREATE'
  if (!group && type !== 'C2C_MESSAGE_CREATE') return undefined
  const author = typeof record.author === 'object' && record.author !== null ? record.author as Record<string, unknown> : undefined
  const openid = group ? author?.member_openid : author?.user_openid
  if (typeof openid !== 'string') return undefined
  const text = typeof record.content === 'string' ? record.content.trim() : ''
  const { attachments, dropped } = readQqAttachments(record.attachments)
  if (text.length === 0 && attachments.length === 0) return undefined
  // Real group dispatches carry `group_openid` as the chat target; fall back to
  // `member_openid` when absent so existing fixture shapes keep matching.
  const groupOpenid = group && typeof record.group_openid === 'string' && record.group_openid.length > 0 ? record.group_openid : undefined
  const chatId = groupOpenid ?? openid
  // The open platform exposes only pseudo ids: this openid identifies the sender.
  const msgId = typeof record.id === 'string' ? record.id : ''
  return {
    chatId,
    senderId: openid,
    text,
    msgId,
    group,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(dropped > 0 ? { droppedAttachments: dropped } : {}),
  }
}

/** Whether a URL points at a QQ OpenAPI host that expects the `QQBot` token header. */
function isQqApiHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'api.sgroup.qq.com' || lower.endsWith('.sgroup.qq.com') || lower === 'bots.qq.com'
}

/** Whether a URL points at a Tencent QQ media host eligible for token fallback on 401/403. */
function isQqMediaHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return isQqApiHost(lower) || lower === 'qq.com' || lower.endsWith('.qq.com') || lower.endsWith('.qq.com.cn')
}

/**
 * Compute the request headers for downloading one QQ attachment URL.
 * Sends `Authorization: QQBot <token>` only to QQ OpenAPI hosts so the bot token
 * is never leaked to arbitrary URLs.
 * @param url - the attachment URL.
 * @param accessToken - the current QQ app access token.
 * @returns the headers object, or undefined when no auth header should be attached proactively.
 */
export function qqDownloadHeaders(url: string, accessToken: string): Record<string, string> | undefined {
  let hostname: string
  try {
    hostname = new URL(url).hostname
  } catch {
    return undefined
  }
  return isQqApiHost(hostname) ? { Authorization: `QQBot ${accessToken}` } : undefined
}

/**
 * Download one QQ inbound attachment, attaching the OpenAPI token when required
 * and enforcing the 48 MiB size cap.
 * @param url - the HTTPS attachment URL.
 * @param getToken - mints or returns the cached QQ app access token.
 * @returns the downloaded bytes.
 * @throws when the download fails, is empty, or exceeds {@link QQ_INBOUND_MEDIA_MAX_BYTES}.
 */
export async function downloadQqAttachment(url: string, getToken: () => Promise<string>): Promise<Uint8Array> {
  const parsed = new URL(url)
  const initialHeaders = isQqApiHost(parsed.hostname)
    ? { Authorization: `QQBot ${await getToken()}` }
    : undefined
  let response = await fetch(url, {
    ...(initialHeaders !== undefined ? { headers: initialHeaders } : {}),
    signal: AbortSignal.timeout(QQ_MEDIA_TIMEOUT_MS),
  })
  // Signed QQ multimedia URLs usually download anonymously; retry once with OpenAPI
  // auth when a QQ-owned host explicitly asks for credentials.
  if ((response.status === 401 || response.status === 403) && initialHeaders === undefined && isQqMediaHost(parsed.hostname)) {
    response = await fetch(url, {
      headers: { Authorization: `QQBot ${await getToken()}` },
      signal: AbortSignal.timeout(QQ_MEDIA_TIMEOUT_MS),
    })
  }
  if (!response.ok) throw new Error(`QQ media download failed: HTTP ${response.status}`)
  const declaredLength = Number.parseInt(response.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(declaredLength) && declaredLength > QQ_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`QQ media exceeds ${QQ_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0) throw new Error('QQ media download returned empty payload')
  if (bytes.byteLength > QQ_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`QQ media exceeds ${QQ_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  return bytes
}

/** The REST body for one passive reply to an inbound message. */
export function buildQqSendBody(text: string, msgId: string, msgSeq: number): unknown {
  return { msg_type: 0, content: text, msg_id: msgId, msg_seq: msgSeq }
}

/** The send route of one chat. */
export function qqSendUrl(chatId: string, group: boolean): string {
  return group
    ? `${QQ_API_BASE}/v2/groups/${encodeURIComponent(chatId)}/messages`
    : `${QQ_API_BASE}/v2/users/${encodeURIComponent(chatId)}/messages`
}

/** The OpenAPI v2 rich-media upload route of one chat. */
export function qqMediaUploadUrl(chatId: string, group: boolean): string {
  return group
    ? `${QQ_API_BASE}/v2/groups/${encodeURIComponent(chatId)}/files`
    : `${QQ_API_BASE}/v2/users/${encodeURIComponent(chatId)}/files`
}

/**
 * Build the OpenAPI v2 `/files` upload payload for one outbound media item.
 * QQ official bots only expose image (`file_type=1`), video (`2`), and voice (`3`)
 * uploads; general file upload (`file_type=4`) is not open, so `kind: 'file'` throws
 * and lets the outbox degrade to a text notice.
 * @param media - the outbound media item.
 * @returns the JSON upload body carrying base64 `file_data` and `srv_send_msg: false`.
 * @throws when the media kind is unsupported (`file`), empty, or exceeds {@link QQ_IMAGE_MAX_BYTES}.
 */
export function buildQqMediaUploadBody(
  media: Pick<BotMedia, 'kind' | 'bytes'>,
): { readonly file_type: number; readonly file_data: string; readonly srv_send_msg: false } {
  if (media.kind !== 'image') {
    throw new Error('QQ OpenAPI v2 does not support outbound file attachments (file_type=4 is not open)')
  }
  if (media.bytes.byteLength === 0) {
    throw new Error('QQ media upload refuses empty payload')
  }
  if (media.bytes.byteLength > QQ_IMAGE_MAX_BYTES) {
    throw new Error(`QQ image exceeds ${QQ_IMAGE_MAX_BYTES} byte limit`)
  }
  return {
    file_type: QQ_FILE_TYPE_IMAGE,
    file_data: Buffer.from(media.bytes).toString('base64'),
    srv_send_msg: false,
  }
}

/**
 * Build the REST body for one passive rich-media reply (`msg_type=7`).
 * @param fileInfo - the `file_info` token returned by `/files`.
 * @param msgId - the inbound `msg_id` being replied to.
 * @param msgSeq - the per-`msg_id` reply sequence number.
 * @param caption - optional caption text.
 * @returns the JSON message body.
 */
export function buildQqMediaSendBody(fileInfo: string, msgId: string, msgSeq: number, caption?: string): unknown {
  const trimmed = caption?.trim()
  return {
    msg_type: QQ_MSG_TYPE_MEDIA,
    media: { file_info: fileInfo },
    ...(trimmed !== undefined && trimmed.length > 0 ? { content: trimmed } : {}),
    msg_id: msgId,
    msg_seq: msgSeq,
  }
}

/** The adapter: token minting, managed gateway socket, REST text and rich-media sends. */
export const createQqAdapter: BotAdapterFactory = (config, hooks) => {
  const { appId, clientSecret } = config as { appId: string; clientSecret: string }
  let ws: ReconnectingWs | undefined
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined
  let lastSequence: number | null = null
  let accessToken: string | undefined
  let tokenExpiresAt = 0
  let droppedMediaCount = 0
  // chatId → the last inbound msg_id, how many replies used it, and the chat kind.
  const passive = new Map<string, { msgId: string; seq: number; group: boolean }>()

  const clearHeartbeat = (): void => {
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
  }

  const token = async (): Promise<string> => {
    if (accessToken !== undefined && Date.now() < tokenExpiresAt) return accessToken
    const body = await postBotJson(QQ_TOKEN_API, { appId, clientSecret })
    const value = stringField(body, 'access_token')
    if (value === undefined) throw new Error('access_token missing from token API')
    const expires = Number.parseInt(stringField(body, 'expires_in') ?? '', 10)
    accessToken = value
    tokenExpiresAt = Date.now() + (Number.isFinite(expires) ? expires - 60 : 600) * 1000
    return value
  }

  const nextPassive = (chatId: string): { readonly msgId: string; readonly seq: number; readonly group: boolean } => {
    const pending = passive.get(chatId)
    // Passive replies must cite an inbound msg_id; without one the send is refused.
    const msgId = pending?.msgId ?? ''
    const seq = (pending?.seq ?? 0) + 1
    const group = pending?.group === true
    if (pending !== undefined) passive.set(chatId, { msgId, seq, group })
    return { msgId, seq, group }
  }

  const handle = (socket: ReconnectingWs, frame: QqFrame): void => {
    if (frame.s !== undefined) lastSequence = frame.s
    if (frame.op === 10) {
      const interval = (frame.data as { heartbeat_interval?: unknown } | undefined)?.heartbeat_interval
      if (accessToken !== undefined) socket.send(buildQqIdentify(accessToken))
      if (typeof interval === 'number' && interval > 0) {
        clearHeartbeat()
        heartbeatTimer = setInterval(() => {
          socket.send(JSON.stringify({ op: 1, d: lastSequence }))
        }, interval)
      }
      return
    }
    if (frame.op === 0 && (frame.t === 'C2C_MESSAGE_CREATE' || frame.t === 'GROUP_AT_MESSAGE_CREATE')) {
      const rawAttachments = typeof frame.data === 'object' && frame.data !== null
        ? (frame.data as { attachments?: unknown }).attachments
        : undefined
      const { dropped } = readQqAttachments(rawAttachments)
      if (dropped > 0) {
        droppedMediaCount += dropped
        console.warn(`pocket bots: qq dropped ${dropped} unsupported or oversized attachment(s) (total: ${droppedMediaCount})`)
      }
      const message = readQqMessage(frame.t ?? '', frame.data)
      if (message !== undefined) {
        if (message.msgId.length > 0) passive.set(message.chatId, { msgId: message.msgId, seq: 0, group: message.group })
        const media: readonly BotInboundMedia[] = (message.attachments ?? []).map(attachment => ({
          kind: attachment.kind,
          ...(attachment.mime !== undefined ? { mime: attachment.mime } : {}),
          ...(attachment.filename !== undefined ? { filename: attachment.filename } : {}),
          resolve: async () => ({ bytes: await downloadQqAttachment(attachment.url, token) }),
        }))
        hooks.onInbound({
          chatId: message.chatId,
          senderId: message.senderId,
          messageId: message.msgId,
          text: message.text,
          ...(media.length > 0 ? { media } : {}),
        } satisfies BotInbound)
      }
    }
  }

  return {
    async start() {
      hooks.onStatus('starting')
      accessToken = await token()
      /** Gateway URLs are issued per session, so every dial re-fetches one. */
      const mintUrl = async (): Promise<WebSocket> => {
        const accessTokenNow = await token()
        const gateway = stringField(await fetchBotJson(`${QQ_API_BASE}/gateway`, {
          headers: { Authorization: `QQBot ${accessTokenNow}` },
        }), 'url')
        if (gateway === undefined) throw new Error('gateway URL missing from /gateway')
        return new WebSocket(gateway)
      }
      ws = new ReconnectingWs(
        () => mintUrl(),
        {
          onOpen: () => {
            hooks.onStatus('online')
          },
          onMessage: (data) => {
            if (typeof data !== 'string' || ws === undefined) return
            const frame = parseQqFrame(data)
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
      await waitForSocketReady(() => lastSequence !== null, {
        channel: 'qq',
        awaited: 'gateway READY did not arrive',
      })
    },
    async stop() {
      clearHeartbeat()
      ws?.stop()
      ws = undefined
    },
    async send(chatId, text) {
      const credential = await token()
      const { msgId, seq, group } = nextPassive(chatId)
      for (const piece of chunkText(text, QQ_MESSAGE_LIMIT)) {
        await postBotJson(qqSendUrl(chatId, group), buildQqSendBody(piece, msgId, seq), {
          Authorization: `QQBot ${credential}`,
        })
      }
    },
    async sendMedia(chatId, media) {
      const uploadBody = buildQqMediaUploadBody(media)
      const credential = await token()
      const { msgId, seq, group } = nextPassive(chatId)
      const uploaded = await postBotJson(qqMediaUploadUrl(chatId, group), uploadBody, {
        Authorization: `QQBot ${credential}`,
      })
      const fileInfo = stringField(uploaded, 'file_info')
      if (fileInfo === undefined) throw new Error('file_info missing from QQ /files response')
      await postBotJson(qqSendUrl(chatId, group), buildQqMediaSendBody(fileInfo, msgId, seq, media.caption), {
        Authorization: `QQBot ${credential}`,
      })
    },
    async probe() {
      await token()
    },
  }
}

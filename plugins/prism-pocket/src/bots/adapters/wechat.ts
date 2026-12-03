/**
 * WeChat Official-Account adapter: receive rides the encrypted callback
 * route, replies go through the customer-service send API. The signature
 * check, envelope decrypt, callback verification, temporary media URLs, and
 * send bodies are pure and tested; the adapter carries the access-token cache.
 * WeChat Official Accounts have no group-chat model (S2.4 N/A).
 *
 * @module @prism/prism-pocket/bots/adapters
 */

import type { BotAdapterFactory, BotInbound, BotInboundMedia, BotMedia, WechatConfig } from '../types.ts'
import { chunkText } from '../shared/chunk.ts'
import { fetchBotJson, postBotJson, postBotMultipart, stringField } from '../shared/http.ts'
import { callbackSignature, decryptWechatMessage, encryptWechatMessage, timingSafeStringEquals } from '../shared/sign.ts'
import { buildEncryptedReply, readXmlField } from '../shared/xml.ts'

/** Per-message character limit of the customer-service text message. */
export const WECHAT_MESSAGE_LIMIT = 2000

/** Base URL of the Official Account API. */
export const WECHAT_API_BASE = 'https://api.weixin.qq.com'

/** Maximum inbound temporary media size admitted before refusing the download. */
export const WECHAT_INBOUND_MEDIA_MAX_BYTES = 48 * 1024 * 1024

/** Maximum outbound image size accepted by `cgi-bin/media/upload?type=image` (10 MiB). */
export const WECHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024

/** Maximum outbound voice size accepted by `cgi-bin/media/upload?type=voice` (2 MiB). */
export const WECHAT_VOICE_MAX_BYTES = 2 * 1024 * 1024

/** How long one temporary media download may take before timing out. */
export const WECHAT_MEDIA_TIMEOUT_MS = 30_000

/** Outbound temporary media types supported by the customer-service API (files are unsupported). */
export type WechatOutboundMediaType = 'image' | 'voice'

/** MIME mapping for common WeChat voice callback `<Format>` tags. */
const WECHAT_VOICE_MIME: Readonly<Record<string, string>> = {
  amr: 'audio/amr',
  speex: 'audio/speex',
  mp3: 'audio/mpeg',
  silk: 'audio/silk',
}

/**
 * Verify one callback request's signature.
 * @param token - the console-configured callback token.
 * @param signature - the request's `signature` query parameter.
 * @param timestamp - the request's `timestamp` query parameter.
 * @param nonce - the request's `nonce` query parameter.
 * @returns whether the signature matches.
 */
export function verifyWechatCallback(token: string, signature: string, timestamp: string, nonce: string): boolean {
  return timingSafeStringEquals(callbackSignature(token, timestamp, nonce), signature)
}

/** One parsed inbound temporary media reference carried by a WeChat callback. */
export interface WechatCallbackMedia {
  readonly kind: BotInboundMedia['kind']
  readonly mediaId: string
  /** Declared voice format (`amr`, `speex`, etc.), when present on voice callbacks. */
  readonly format?: string
  readonly mime?: string
  readonly filename?: string
}

/** One decrypted callback message, narrowed to the fields the adapter reads. */
export interface WechatCallbackMessage {
  readonly from: string
  readonly to: string
  readonly msgType: string
  readonly content?: string
  /** The platform message id, when the message carries one. */
  readonly msgId?: string
  /** Temporary media descriptor for image, voice, and video/shortvideo callbacks. */
  readonly media?: WechatCallbackMedia
  /** Speech-to-text transcript when the Official Account enabled voice recognition. */
  readonly recognition?: string
}

/**
 * Extract the temporary media reference from one decrypted callback XML body.
 * Image maps to `'image'`, voice maps to `'voice'`, and video/shortvideo maps
 * to `'file'`; text and event messages carry no media.
 * @param msgType - the callback's `<MsgType>` value.
 * @param plaintext - the decrypted XML body.
 * @returns the media reference, or undefined when not a supported media callback.
 */
export function readWechatCallbackMedia(msgType: string, plaintext: string): WechatCallbackMedia | undefined {
  const mediaId = readXmlField(plaintext, 'MediaId')
  if (mediaId === undefined) return undefined
  const type = msgType.trim().toLowerCase()
  if (type === 'image') {
    // WeChat XML carries no MIME tag on image callbacks; Official Account images are JPEG/PNG/GIF.
    return { kind: 'image', mediaId, mime: 'image/jpeg', filename: 'image.jpg' }
  }
  if (type === 'voice') {
    const format = readXmlField(plaintext, 'Format')?.trim().toLowerCase()
    const mime = (format !== undefined ? WECHAT_VOICE_MIME[format] : undefined) ?? 'audio/amr'
    const ext = format !== undefined && format.length > 0 ? format : 'amr'
    return {
      kind: 'voice',
      mediaId,
      ...(format !== undefined && format.length > 0 ? { format } : {}),
      mime,
      filename: `voice.${ext}`,
    }
  }
  if (type === 'video' || type === 'shortvideo') {
    return { kind: 'file', mediaId, mime: 'video/mp4', filename: 'video.mp4' }
  }
  return undefined
}

/**
 * Decrypt and narrow one callback body; non-text messages decrypt to a
 * message with no content and carry `media` when image/voice/video.
 * @param config - the channel credentials.
 * @param xml - the raw callback body.
 * @returns the message view, or undefined when verification fails.
 */
export function readWechatCallback(config: WechatConfig, xml: string): WechatCallbackMessage | undefined {
  const encrypt = readXmlField(xml, 'Encrypt')
  if (encrypt === undefined) return undefined
  const appId = config.appId
  const plaintext = decryptWechatMessage(config.encodingAesKey, encrypt, appId)
  if (plaintext === undefined) return undefined
  const from = readXmlField(plaintext, 'FromUserName')
  const to = readXmlField(plaintext, 'ToUserName')
  const msgType = readXmlField(plaintext, 'MsgType')
  if (from === undefined || to === undefined || msgType === undefined) return undefined
  const content = readXmlField(plaintext, 'Content')
  const msgId = readXmlField(plaintext, 'MsgId')
  const media = readWechatCallbackMedia(msgType, plaintext)
  const recognition = readXmlField(plaintext, 'Recognition')
  return {
    from,
    to,
    msgType,
    ...(content !== undefined ? { content } : {}),
    ...(msgId !== undefined ? { msgId } : {}),
    ...(media !== undefined ? { media } : {}),
    ...(recognition !== undefined ? { recognition } : {}),
  }
}

/**
 * Resolve the URL-verification echo: plaintext in plain mode, a decryption in
 * encrypted mode.
 * @param config - the channel credentials.
 * @param echoStr - the request's `echostr` query parameter.
 * @returns the string the platform expects back, or undefined when neither reading applies.
 */
export function resolveWechatVerifyEcho(config: WechatConfig, echoStr: string): string | undefined {
  return decryptWechatMessage(config.encodingAesKey, echoStr, config.appId) ?? echoStr
}

/** Build one passive encrypted text reply (unused for the async flow, kept for completeness). */
export function buildWechatPassiveReply(config: WechatConfig, from: string, text: string, timestamp: string, nonce: string): string | undefined {
  const xml = [
    '<xml>',
    `<ToUserName><![CDATA[${from}]]></ToUserName>`,
    `<FromUserName><![CDATA[${config.appId}]]></FromUserName>`,
    `<CreateTime>${Math.floor(Date.now() / 1000)}</CreateTime>`,
    '<MsgType><![CDATA[text]]></MsgType>',
    `<Content><![CDATA[${text.replace(/\]\]>/gu, ']]&gt;')}]]></Content>`,
    '</xml>',
  ].join('')
  const encrypt = encryptWechatMessage(config.encodingAesKey, xml, config.appId)
  if (encrypt === undefined) return undefined
  return buildEncryptedReply(encrypt, callbackSignature(config.token, timestamp, nonce, encrypt), timestamp, nonce)
}

/**
 * Throw when a WeChat API JSON response carries a non-zero `errcode` (WeChat
 * reports application errors such as expired 48h customer-service windows on HTTP 200).
 * @param body - the parsed JSON response.
 * @param action - short label naming the API call for the error message.
 * @throws when `errcode` is a non-zero number.
 */
export function checkWechatApiError(body: unknown, action: string): void {
  if (typeof body !== 'object' || body === null) return
  const record = body as { errcode?: unknown; errmsg?: unknown }
  if (typeof record.errcode === 'number' && record.errcode !== 0) {
    const errmsg = typeof record.errmsg === 'string' ? record.errmsg : 'unknown error'
    throw new Error(`wechat ${action} failed (${record.errcode}): ${errmsg}`)
  }
}

/** Build the temporary media download URL (`cgi-bin/media/get`). */
export function wechatMediaGetUrl(accessToken: string, mediaId: string): string {
  return `${WECHAT_API_BASE}/cgi-bin/media/get?access_token=${encodeURIComponent(accessToken)}&media_id=${encodeURIComponent(mediaId)}`
}

/** Build the temporary media upload URL (`cgi-bin/media/upload`). */
export function wechatMediaUploadUrl(accessToken: string, type: WechatOutboundMediaType): string {
  return `${WECHAT_API_BASE}/cgi-bin/media/upload?access_token=${encodeURIComponent(accessToken)}&type=${type}`
}

/** Build the customer-service message send URL (`cgi-bin/message/custom/send`). */
export function wechatCustomSendUrl(accessToken: string): string {
  return `${WECHAT_API_BASE}/cgi-bin/message/custom/send?access_token=${encodeURIComponent(accessToken)}`
}

/**
 * Build one customer-service media send body (`image` or `voice`).
 * @param chatId - the subscriber's OpenID (`touser`).
 * @param type - the media message type (`'image'` or `'voice'`).
 * @param mediaId - the `media_id` returned by `cgi-bin/media/upload`.
 * @returns the JSON request payload.
 */
export function buildWechatCustomMediaBody(chatId: string, type: WechatOutboundMediaType, mediaId: string): unknown {
  return type === 'image'
    ? { touser: chatId, msgtype: 'image', image: { media_id: mediaId } }
    : { touser: chatId, msgtype: 'voice', voice: { media_id: mediaId } }
}

/**
 * Validate one outbound {@link BotMedia} item against Official Account constraints.
 * WeChat Official Account customer-service messages do not support arbitrary file
 * attachments; `kind: 'file'` throws immediately so the outbox degrades to text.
 * @param media - the outbound media item.
 * @returns the Official Account upload type (`'image'`).
 * @throws when `media.kind` is `'file'`, empty, or exceeds {@link WECHAT_IMAGE_MAX_BYTES}.
 */
export function assertWechatOutboundMedia(media: Pick<BotMedia, 'kind' | 'bytes'>): 'image' {
  if (media.kind !== 'image') {
    throw new Error('WeChat Official Account does not support outbound file attachments')
  }
  if (media.bytes.byteLength === 0) {
    throw new Error('WeChat media upload refuses empty payload')
  }
  if (media.bytes.byteLength > WECHAT_IMAGE_MAX_BYTES) {
    throw new Error(`WeChat image exceeds ${WECHAT_IMAGE_MAX_BYTES} byte limit`)
  }
  return 'image'
}

/**
 * Validate one outbound voice payload against the Official Account 2 MiB limit.
 * @param bytes - the audio bytes to upload.
 * @throws when empty or over {@link WECHAT_VOICE_MAX_BYTES}.
 */
export function assertWechatVoiceUpload(bytes: Uint8Array): void {
  if (bytes.byteLength === 0) throw new Error('WeChat voice upload refuses empty payload')
  if (bytes.byteLength > WECHAT_VOICE_MAX_BYTES) {
    throw new Error(`WeChat voice exceeds ${WECHAT_VOICE_MAX_BYTES} byte limit`)
  }
}

/**
 * Mint one Official Account access token through `cgi-bin/token`.
 * @param config - the app id and app secret.
 * @returns the token and its lifetime in seconds.
 */
export async function fetchWechatAccessToken(
  config: Pick<WechatConfig, 'appId' | 'appSecret'>,
): Promise<{ readonly token: string; readonly expiresIn: number }> {
  const url = `${WECHAT_API_BASE}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(config.appId)}&secret=${encodeURIComponent(config.appSecret)}`
  const body = await fetchBotJson(url)
  checkWechatApiError(body, 'token')
  const value = stringField(body, 'access_token')
  if (value === undefined) throw new Error(`token request failed: ${JSON.stringify(body)}`)
  const expires = (body as { expires_in?: unknown }).expires_in
  return { token: value, expiresIn: typeof expires === 'number' ? expires : 7200 }
}

/** Read one binary response body while enforcing the inbound media size cap. */
async function readBoundedBytes(response: Response, label: string): Promise<Uint8Array> {
  const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(declared) && declared > WECHAT_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`WeChat ${label} exceeds ${WECHAT_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0) throw new Error(`WeChat ${label} returned empty payload`)
  if (bytes.byteLength > WECHAT_INBOUND_MEDIA_MAX_BYTES) {
    throw new Error(`WeChat ${label} exceeds ${WECHAT_INBOUND_MEDIA_MAX_BYTES} byte limit`)
  }
  return bytes
}

/**
 * Download one temporary media item through `cgi-bin/media/get`.
 * Handles WeChat's HTTP-200 JSON error bodies and the `{ video_url }` JSON
 * indirection returned for video temporary media.
 * @param accessToken - a valid Official Account access token.
 * @param mediaId - the callback's `<MediaId>`.
 * @returns the downloaded bytes and declared MIME type, when present.
 * @throws when the download fails, WeChat reports an `errcode`, or the payload exceeds 48 MiB.
 */
export async function downloadWechatMedia(
  accessToken: string,
  mediaId: string,
): Promise<{ readonly bytes: Uint8Array; readonly mime?: string }> {
  const response = await fetch(wechatMediaGetUrl(accessToken, mediaId), {
    signal: AbortSignal.timeout(WECHAT_MEDIA_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`WeChat media/get failed: HTTP ${response.status}`)
  const contentType = response.headers.get('content-type') ?? ''
  const normalizedMime = contentType.split(';')[0]?.trim().toLowerCase()
  const bytes = await readBoundedBytes(response, 'media/get')
  if (normalizedMime === 'application/json' || normalizedMime === 'text/plain') {
    let parsed: unknown
    try {
      parsed = JSON.parse(Buffer.from(bytes).toString('utf8'))
    } catch {
      parsed = undefined
    }
    if (typeof parsed === 'object' && parsed !== null) {
      checkWechatApiError(parsed, 'media/get')
      const videoUrl = stringField(parsed, 'video_url')
      if (videoUrl !== undefined && (videoUrl.startsWith('https://') || videoUrl.startsWith('http://'))) {
        const videoResponse = await fetch(videoUrl, { signal: AbortSignal.timeout(WECHAT_MEDIA_TIMEOUT_MS) })
        if (!videoResponse.ok) throw new Error(`WeChat video download failed: HTTP ${videoResponse.status}`)
        const videoMime = (videoResponse.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
        const videoBytes = await readBoundedBytes(videoResponse, 'video download')
        return { bytes: videoBytes, ...(videoMime !== undefined && videoMime.length > 0 ? { mime: videoMime } : {}) }
      }
    }
  }
  return { bytes, ...(normalizedMime !== undefined && normalizedMime.length > 0 ? { mime: normalizedMime } : {}) }
}

/**
 * Wrap one parsed {@link WechatCallbackMedia} into a lazy {@link BotInboundMedia}
 * whose bytes are fetched only after chat authority passes.
 * @param media - the parsed media descriptor from {@link readWechatCallback}.
 * @param getToken - mints or returns the Official Account access token.
 * @returns the lazy inbound media handle.
 */
export function wechatInboundMedia(media: WechatCallbackMedia, getToken: () => Promise<string>): BotInboundMedia {
  return {
    kind: media.kind,
    ...(media.mime !== undefined ? { mime: media.mime } : {}),
    ...(media.filename !== undefined ? { filename: media.filename } : {}),
    resolve: async () => {
      const credential = await getToken()
      const { bytes } = await downloadWechatMedia(credential, media.mediaId)
      return { bytes }
    },
  }
}

/**
 * Convert one parsed {@link WechatCallbackMessage} into a normalized {@link BotInbound}
 * carrying text and/or lazy temporary-media resolution.
 * @param message - the decrypted callback message.
 * @param getToken - mints or returns the Official Account access token.
 * @returns the inbound message, or undefined when neither text nor supported media is present.
 */
export function toWechatInbound(
  message: WechatCallbackMessage,
  getToken: () => Promise<string>,
): BotInbound | undefined {
  const text = (message.content ?? message.recognition ?? '').trim()
  if (text.length === 0 && message.media === undefined) return undefined
  return {
    chatId: message.from,
    senderId: message.from,
    messageId: message.msgId ?? '',
    text,
    ...(message.media !== undefined ? { media: [wechatInboundMedia(message.media, getToken)] } : {}),
  }
}

/** The adapter: access-token cache plus the customer-service text and media sends. */
export const createWechatAdapter: BotAdapterFactory = (config, hooks) => {
  const fields = config as WechatConfig
  let accessToken: { token: string; expiresAt: number } | undefined

  const token = async (): Promise<string> => {
    if (accessToken !== undefined && Date.now() < accessToken.expiresAt) return accessToken.token
    const minted = await fetchWechatAccessToken(fields)
    accessToken = { token: minted.token, expiresAt: Date.now() + Math.max(minted.expiresIn - 60, 60) * 1000 }
    return minted.token
  }

  return {
    async start() {
      hooks.onStatus('starting')
      await token()
      // Callback channels are online once their credentials verify; the route delivers inbound messages.
      hooks.onStatus('online')
    },
    async stop() {
      accessToken = undefined
    },
    async send(chatId, text) {
      const credential = await token()
      for (const piece of chunkText(text, WECHAT_MESSAGE_LIMIT)) {
        const result = await postBotJson(wechatCustomSendUrl(credential), {
          touser: chatId,
          msgtype: 'text',
          text: { content: piece },
        })
        checkWechatApiError(result, 'custom/send')
      }
    },
    async sendMedia(chatId, media) {
      const uploadType = assertWechatOutboundMedia(media)
      const credential = await token()
      const uploaded = await postBotMultipart(
        wechatMediaUploadUrl(credential, uploadType),
        {},
        { field: 'media', filename: media.filename, mime: media.mime, bytes: media.bytes },
      )
      checkWechatApiError(uploaded, 'media/upload')
      const mediaId = stringField(uploaded, 'media_id')
      if (mediaId === undefined) throw new Error('media_id missing from WeChat media/upload response')
      // Customer-service sends only succeed inside the 48-hour interaction window; errcode throws for fallback.
      const sent = await postBotJson(
        wechatCustomSendUrl(credential),
        buildWechatCustomMediaBody(chatId, uploadType, mediaId),
      )
      checkWechatApiError(sent, 'custom/send')
    },
    async probe() {
      await token()
    },
  }
}

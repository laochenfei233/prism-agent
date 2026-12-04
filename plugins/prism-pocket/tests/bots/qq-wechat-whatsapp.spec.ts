/**
 * QQ, WeChat Official Account, and WhatsApp Cloud API adapter upgrades:
 * inbound media parsing and download gates (S2.2), outbound media request
 * builders, size caps, and unsupported-kind rejections (S2.3), and WhatsApp
 * group mention filtering with `@` stripping (S2.4). No live network.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { encryptWechatMessage } from '../../src/bots/shared/sign.ts'
import { buildEncryptedReply } from '../../src/bots/shared/xml.ts'
import {
  QQ_FILE_TYPE_IMAGE,
  QQ_IMAGE_MAX_BYTES,
  QQ_INBOUND_MEDIA_MAX_BYTES,
  QQ_MSG_TYPE_MEDIA,
  buildQqMediaSendBody,
  buildQqMediaUploadBody,
  createQqAdapter,
  downloadQqAttachment,
  qqDownloadHeaders,
  qqMediaUploadUrl,
  readQqAttachments,
  readQqMessage,
} from '../../src/bots/adapters/qq.ts'
import {
  WECHAT_IMAGE_MAX_BYTES,
  WECHAT_INBOUND_MEDIA_MAX_BYTES,
  WECHAT_VOICE_MAX_BYTES,
  assertWechatOutboundMedia,
  assertWechatVoiceUpload,
  buildWechatCustomMediaBody,
  checkWechatApiError,
  createWechatAdapter,
  downloadWechatMedia,
  readWechatCallback,
  toWechatInbound,
  wechatMediaGetUrl,
  wechatMediaUploadUrl,
} from '../../src/bots/adapters/wechat.ts'
import {
  WHATSAPP_DOCUMENT_MAX_BYTES,
  WHATSAPP_IMAGE_MAX_BYTES,
  WHATSAPP_INBOUND_MEDIA_MAX_BYTES,
  assertWhatsappMediaSize,
  buildWhatsappMediaSendBody,
  buildWhatsappMediaUploadFields,
  createWhatsappAdapter,
  downloadWhatsappMedia,
  extractWhatsappMentions,
  isWhatsappBotMentioned,
  isWhatsappGroupJid,
  normalizeWhatsappJid,
  readWhatsappMedia,
  readWhatsappMessages,
  stripWhatsappMention,
  toWhatsappInbound,
  whatsappMediaInfoUrl,
  whatsappMediaUploadUrl,
  whatsappMessagesUrl,
} from '../../src/bots/adapters/whatsapp.ts'
import type { BotMedia, WechatConfig } from '../../src/bots/types.ts'

const AES_KEY = 'a'.repeat(43)
const WECHAT_CONFIG: WechatConfig = { appId: 'wx-app', appSecret: 'wx-secret', token: 'tok', encodingAesKey: AES_KEY }

/** Unwrap an optional value the test requires. */
function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a defined value in test')
  return value
}

/** Build one encrypted WeChat callback body from plaintext inner XML. */
function encryptedWechatXml(innerXml: string, config: WechatConfig = WECHAT_CONFIG): string {
  const cipher = defined(encryptWechatMessage(config.encodingAesKey, innerXml, config.appId))
  return buildEncryptedReply(cipher, 'sig', '111', 'n1')
}

/** Build one minimal BotMedia fixture. */
function botMedia(kind: 'image' | 'file', byteLength = 4, caption?: string): BotMedia {
  return {
    kind,
    filename: kind === 'image' ? 'pic.png' : 'doc.pdf',
    mime: kind === 'image' ? 'image/png' : 'application/pdf',
    bytes: new Uint8Array(byteLength).fill(1),
    ...(caption !== undefined ? { caption } : {}),
  }
}

/** Create a lightweight Response returning JSON. */
function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('QQ S2.2 inbound media & S2.4 group chat', () => {
  it('narrows supported attachments, normalizes protocol-relative URLs, and counts dropped items', () => {
    const parsed = readQqAttachments([
      { content_type: 'image/png; charset=binary', url: '//multimedia.nt.qq.com.cn/a.png', filename: 'a.png', size: 128 },
      { content_type: 'voice', url: 'https://multimedia.nt.qq.com.cn/v.silk', filename: 'v.silk', size: 64 },
      { content_type: 'audio/ogg', url: 'https://multimedia.nt.qq.com.cn/v.ogg' },
      { content_type: 'file', url: 'https://multimedia.nt.qq.com.cn/f.bin', filename: 'f.bin', size: 512 },
      { content_type: 'application/pdf', url: 'https://multimedia.nt.qq.com.cn/r.pdf', filename: 'r.pdf' },
      // Unsupported / invalid items must be dropped and counted.
      { content_type: 'sticker', url: 'https://multimedia.nt.qq.com.cn/s.png' },
      { content_type: 'image/jpeg', url: '' },
      { content_type: 'image/jpeg', url: 'http://insecure.example.com/a.jpg' },
      { content_type: 'image/png', url: 'https://multimedia.nt.qq.com.cn/huge.png', size: QQ_INBOUND_MEDIA_MAX_BYTES + 1 },
      null,
    ])
    expect(parsed.attachments).toEqual([
      { kind: 'image', url: 'https://multimedia.nt.qq.com.cn/a.png', mime: 'image/png', filename: 'a.png', size: 128 },
      { kind: 'voice', url: 'https://multimedia.nt.qq.com.cn/v.silk', mime: 'audio/silk', filename: 'v.silk', size: 64 },
      { kind: 'voice', url: 'https://multimedia.nt.qq.com.cn/v.ogg', mime: 'audio/ogg' },
      { kind: 'file', url: 'https://multimedia.nt.qq.com.cn/f.bin', filename: 'f.bin', size: 512 },
      { kind: 'file', url: 'https://multimedia.nt.qq.com.cn/r.pdf', mime: 'application/pdf', filename: 'r.pdf' },
    ])
    expect(parsed.dropped).toBe(5)
  })

  it('admits media-only C2C and GROUP_AT_MESSAGE_CREATE dispatches and resolves group_openid', () => {
    const mediaOnly = readQqMessage('C2C_MESSAGE_CREATE', {
      id: 'm-img',
      content: '   ',
      author: { user_openid: 'U1' },
      attachments: [
        { content_type: 'image/jpeg', url: 'https://multimedia.nt.qq.com.cn/1.jpg', filename: '1.jpg' },
        { content_type: 'ark', url: 'https://multimedia.nt.qq.com.cn/card' },
      ],
    })
    expect(mediaOnly).toEqual({
      chatId: 'U1',
      senderId: 'U1',
      text: '',
      msgId: 'm-img',
      group: false,
      attachments: [{ kind: 'image', url: 'https://multimedia.nt.qq.com.cn/1.jpg', mime: 'image/jpeg', filename: '1.jpg' }],
      droppedAttachments: 1,
    })

    const groupMsg = readQqMessage('GROUP_AT_MESSAGE_CREATE', {
      id: 'm-grp',
      content: ' hello ',
      group_openid: 'G99',
      author: { member_openid: 'M1' },
    })
    expect(groupMsg).toEqual({
      chatId: 'G99',
      senderId: 'M1',
      text: 'hello',
      msgId: 'm-grp',
      group: true,
    })

    // Only unsupported attachments and no text: dropped completely.
    expect(readQqMessage('C2C_MESSAGE_CREATE', {
      id: 'm-bad',
      content: '',
      author: { user_openid: 'U1' },
      attachments: [{ content_type: 'sticker', url: '' }],
    })).toBeUndefined()
  })

  it('attaches QQBot auth header only to QQ OpenAPI hosts and falls back on 401 for QQ CDN', async () => {
    expect(qqDownloadHeaders('https://api.sgroup.qq.com/v2/media/1', 'tok')).toEqual({ Authorization: 'QQBot tok' })
    expect(qqDownloadHeaders('https://multimedia.nt.qq.com.cn/file', 'tok')).toBeUndefined()
    expect(qqDownloadHeaders('https://example.com/file', 'tok')).toBeUndefined()

    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('denied', { status: 401 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 8, 7]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const bytes = await downloadQqAttachment('https://multimedia.nt.qq.com.cn/1.jpg', async () => 'fresh-tok')
    expect([...bytes]).toEqual([9, 8, 7])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toBeUndefined()
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual({ Authorization: 'QQBot fresh-tok' })
  })

  it('enforces the 48 MiB download guard on QQ attachments', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(new Uint8Array([1]), {
        status: 200,
        headers: { 'Content-Length': String(QQ_INBOUND_MEDIA_MAX_BYTES + 1) },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(downloadQqAttachment('https://multimedia.nt.qq.com.cn/big.bin', async () => 'tok'))
      .rejects.toThrow(/byte limit/)
  })
})

describe('QQ S2.3 outbound media', () => {
  it('builds upload URLs, base64 upload body, and passive msg_type=7 send body', () => {
    expect(qqMediaUploadUrl('U1', false)).toBe('https://api.sgroup.qq.com/v2/users/U1/files')
    expect(qqMediaUploadUrl('G1', true)).toBe('https://api.sgroup.qq.com/v2/groups/G1/files')

    const upload = buildQqMediaUploadBody(botMedia('image', 3))
    expect(upload).toEqual({
      file_type: QQ_FILE_TYPE_IMAGE,
      file_data: Buffer.from([1, 1, 1]).toString('base64'),
      srv_send_msg: false,
    })

    expect(buildQqMediaSendBody('fi-123', 'msg-1', 2, '  caption  ')).toEqual({
      msg_type: QQ_MSG_TYPE_MEDIA,
      media: { file_info: 'fi-123' },
      content: 'caption',
      msg_id: 'msg-1',
      msg_seq: 2,
    })
    expect(buildQqMediaSendBody('fi-123', 'msg-1', 2)).toEqual({
      msg_type: QQ_MSG_TYPE_MEDIA,
      media: { file_info: 'fi-123' },
      msg_id: 'msg-1',
      msg_seq: 2,
    })
  })

  it('throws on unsupported file kind, empty payload, and oversized images', () => {
    expect(() => buildQqMediaUploadBody(botMedia('file', 10))).toThrow(/file_type=4/)
    expect(() => buildQqMediaUploadBody(botMedia('image', 0))).toThrow(/empty/)
    expect(() => buildQqMediaUploadBody(botMedia('image', QQ_IMAGE_MAX_BYTES + 1))).toThrow(/byte limit/)
  })

  it('uploads an image via /files and delivers msg_type=7 through createQqAdapter.sendMedia', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ access_token: 'qq-tok', expires_in: '7200' }))
      .mockResolvedValueOnce(jsonResp({ file_uuid: 'u1', file_info: 'fi-abc', ttl: 3600 }))
      .mockResolvedValueOnce(jsonResp({ id: 'sent-1' }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = createQqAdapter({ appId: 'app1', clientSecret: 'sec1' }, { onInbound: () => undefined, onStatus: () => undefined })
    await defined(adapter.sendMedia)('U1', botMedia('image', 2, 'look'))

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://api.sgroup.qq.com/v2/users/U1/files')
    expect(fetchMock.mock.calls[2]?.[0]).toBe('https://api.sgroup.qq.com/v2/users/U1/messages')
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
      msg_type: 7,
      media: { file_info: 'fi-abc' },
      content: 'look',
    })

    // File kind throws immediately without issuing another network request.
    await expect(defined(adapter.sendMedia)('U1', botMedia('file', 4))).rejects.toThrow(/file_type=4/)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('WeChat S2.2 inbound media', () => {
  it('parses image, voice, video, and shortvideo callbacks into media descriptors', () => {
    const imgXml = encryptedWechatXml(
      '<xml><ToUserName><![CDATA[wx-app]]></ToUserName><FromUserName><![CDATA[u1]]></FromUserName><MsgType><![CDATA[image]]></MsgType><MediaId><![CDATA[mid-img]]></MediaId><MsgId>101</MsgId></xml>',
    )
    expect(readWechatCallback(WECHAT_CONFIG, imgXml)).toEqual({
      from: 'u1',
      to: 'wx-app',
      msgType: 'image',
      msgId: '101',
      media: { kind: 'image', mediaId: 'mid-img', mime: 'image/jpeg', filename: 'image.jpg' },
    })

    const voiceXml = encryptedWechatXml(
      '<xml><ToUserName><![CDATA[wx-app]]></ToUserName><FromUserName><![CDATA[u1]]></FromUserName><MsgType><![CDATA[voice]]></MsgType><MediaId><![CDATA[mid-v]]></MediaId><Format><![CDATA[amr]]></Format><Recognition><![CDATA[你好]]></Recognition><MsgId>102</MsgId></xml>',
    )
    expect(readWechatCallback(WECHAT_CONFIG, voiceXml)).toEqual({
      from: 'u1',
      to: 'wx-app',
      msgType: 'voice',
      msgId: '102',
      media: { kind: 'voice', mediaId: 'mid-v', format: 'amr', mime: 'audio/amr', filename: 'voice.amr' },
      recognition: '你好',
    })

    const videoXml = encryptedWechatXml(
      '<xml><ToUserName><![CDATA[wx-app]]></ToUserName><FromUserName><![CDATA[u1]]></FromUserName><MsgType><![CDATA[video]]></MsgType><MediaId><![CDATA[mid-vid]]></MediaId><MsgId>103</MsgId></xml>',
    )
    expect(readWechatCallback(WECHAT_CONFIG, videoXml)).toEqual({
      from: 'u1',
      to: 'wx-app',
      msgType: 'video',
      msgId: '103',
      media: { kind: 'file', mediaId: 'mid-vid', mime: 'video/mp4', filename: 'video.mp4' },
    })
  })

  it('builds media/get URLs, downloads binary media, follows video_url, and throws on errcode or >48 MiB', async () => {
    expect(wechatMediaGetUrl('tok+1', 'mid/2')).toBe(
      'https://api.weixin.qq.com/cgi-bin/media/get?access_token=tok%2B1&media_id=mid%2F2',
    )

    const fetchMock = vi.fn<typeof fetch>()
      // 1. Direct binary download
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }))
      // 2. HTTP-200 JSON errcode failure
      .mockResolvedValueOnce(jsonResp({ errcode: 40007, errmsg: 'invalid media_id' }))
      // 3. Video JSON indirection -> actual video bytes
      .mockResolvedValueOnce(jsonResp({ video_url: 'https://video.weixin.qq.com/clip.mp4' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 5]), { status: 200, headers: { 'Content-Type': 'video/mp4' } }))
      // 4. Oversized payload rejected by Content-Length
      .mockResolvedValueOnce(new Response(new Uint8Array([1]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(WECHAT_INBOUND_MEDIA_MAX_BYTES + 1) },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const img = await downloadWechatMedia('tok', 'm1')
    expect([...img.bytes]).toEqual([1, 2, 3])
    expect(img.mime).toBe('image/png')

    await expect(downloadWechatMedia('tok', 'bad')).rejects.toThrow(/40007/)

    const vid = await downloadWechatMedia('tok', 'v1')
    expect([...vid.bytes]).toEqual([4, 5])
    expect(vid.mime).toBe('video/mp4')

    await expect(downloadWechatMedia('tok', 'huge')).rejects.toThrow(/byte limit/)
  })

  it('builds lazy BotInbound from a WeChat voice callback without downloading eagerly', async () => {
    const voiceXml = encryptedWechatXml(
      '<xml><ToUserName><![CDATA[wx-app]]></ToUserName><FromUserName><![CDATA[u1]]></FromUserName><MsgType><![CDATA[voice]]></MsgType><MediaId><![CDATA[mid-v]]></MediaId><Format><![CDATA[speex]]></Format><MsgId>200</MsgId></xml>',
    )
    const msg = defined(readWechatCallback(WECHAT_CONFIG, voiceXml))
    const getToken = vi.fn(async () => 'tok')
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(new Uint8Array([7, 7]), { status: 200, headers: { 'Content-Type': 'audio/speex' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const inbound = defined(toWechatInbound(msg, getToken))
    expect(inbound.text).toBe('')
    expect(inbound.media?.[0]?.kind).toBe('voice')
    expect(getToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()

    const resolved = await defined(inbound.media?.[0]).resolve()
    expect([...resolved.bytes]).toEqual([7, 7])
    expect(getToken).toHaveBeenCalledTimes(1)
  })
})

describe('WeChat S2.3 outbound media', () => {
  it('builds upload URLs and customer-service bodies for image and voice', () => {
    expect(wechatMediaUploadUrl('tok', 'image')).toBe('https://api.weixin.qq.com/cgi-bin/media/upload?access_token=tok&type=image')
    expect(wechatMediaUploadUrl('tok', 'voice')).toBe('https://api.weixin.qq.com/cgi-bin/media/upload?access_token=tok&type=voice')
    expect(buildWechatCustomMediaBody('openid-1', 'image', 'm-img')).toEqual({
      touser: 'openid-1',
      msgtype: 'image',
      image: { media_id: 'm-img' },
    })
    expect(buildWechatCustomMediaBody('openid-1', 'voice', 'm-voice')).toEqual({
      touser: 'openid-1',
      msgtype: 'voice',
      voice: { media_id: 'm-voice' },
    })
  })

  it('throws on unsupported file kind, oversized image/voice, and API errcode', () => {
    expect(() => assertWechatOutboundMedia(botMedia('file', 10))).toThrow(/does not support outbound file/)
    expect(() => assertWechatOutboundMedia(botMedia('image', 0))).toThrow(/empty/)
    expect(() => assertWechatOutboundMedia(botMedia('image', WECHAT_IMAGE_MAX_BYTES + 1))).toThrow(/byte limit/)
    expect(assertWechatOutboundMedia(botMedia('image', 10))).toBe('image')

    expect(() => assertWechatVoiceUpload(new Uint8Array(0))).toThrow(/empty/)
    expect(() => assertWechatVoiceUpload(new Uint8Array(WECHAT_VOICE_MAX_BYTES + 1))).toThrow(/byte limit/)

    expect(() => checkWechatApiError({ errcode: 0, errmsg: 'ok' }, 'custom/send')).not.toThrow()
    expect(() => checkWechatApiError({ errcode: 45015, errmsg: 'response out of time limit' }, 'custom/send')).toThrow(/45015/)
  })

  it('uploads image and sends customer-service message, throwing on file kind or 48h window errcode', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      // Token mint
      .mockResolvedValueOnce(jsonResp({ access_token: 'wx-tok', expires_in: 7200 }))
      // Upload succeeds
      .mockResolvedValueOnce(jsonResp({ type: 'image', media_id: 'wx-mid-1', created_at: 1 }))
      // Customer-service send succeeds
      .mockResolvedValueOnce(jsonResp({ errcode: 0, errmsg: 'ok' }))
      // Second upload succeeds, then customer-service send hits 48h window error
      .mockResolvedValueOnce(jsonResp({ type: 'image', media_id: 'wx-mid-2', created_at: 2 }))
      .mockResolvedValueOnce(jsonResp({ errcode: 45015, errmsg: 'response out of time limit' }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = createWechatAdapter(WECHAT_CONFIG, { onInbound: () => undefined, onStatus: () => undefined })
    // Unsupported file kind rejects before minting a token.
    await expect(defined(adapter.sendMedia)('u1', botMedia('file', 4))).rejects.toThrow(/file/)
    expect(fetchMock).not.toHaveBeenCalled()

    await defined(adapter.sendMedia)('u1', botMedia('image', 4))
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://api.weixin.qq.com/cgi-bin/media/upload?access_token=wx-tok&type=image')
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBeInstanceOf(FormData)
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      touser: 'u1',
      msgtype: 'image',
      image: { media_id: 'wx-mid-1' },
    })

    // 48h window expiry throws so BotOutbox degrades/warns.
    await expect(defined(adapter.sendMedia)('u1', botMedia('image', 4))).rejects.toThrow(/45015/)
  })
})

describe('WhatsApp S2.2 inbound media', () => {
  it('parses image, document, audio, and sticker payloads and maps kinds accurately', () => {
    const body = {
      entry: [{
        changes: [{
          value: {
            messages: [
              { from: '15551110001', id: 'w1', type: 'image', image: { id: 'm-img', mime_type: 'image/png', caption: ' look ' } },
              { from: '15551110001', id: 'w2', type: 'audio', audio: { id: 'm-aud', mime_type: 'audio/ogg; codecs=opus' } },
              { from: '15551110001', id: 'w3', type: 'document', document: { id: 'm-doc', mime_type: 'application/pdf', filename: 'spec.pdf' } },
              { from: '15551110001', id: 'w4', type: 'sticker', sticker: { id: 'm-stk', mime_type: 'image/webp' } },
            ],
          },
        }],
      }],
    }
    expect(readWhatsappMessages(body)).toEqual([
      { from: '15551110001', id: 'w1', text: 'look', media: { kind: 'image', mediaId: 'm-img', mime: 'image/png' } },
      { from: '15551110001', id: 'w2', text: '', media: { kind: 'voice', mediaId: 'm-aud', mime: 'audio/ogg' } },
      { from: '15551110001', id: 'w3', text: '', media: { kind: 'file', mediaId: 'm-doc', mime: 'application/pdf', filename: 'spec.pdf' } },
      { from: '15551110001', id: 'w4', text: '', media: { kind: 'file', mediaId: 'm-stk', mime: 'image/webp' } },
    ])
  })

  it('drops inbound media exceeding 48 MiB at parse time while retaining any caption text', () => {
    const oversizedDoc = readWhatsappMedia({
      type: 'document',
      document: { id: 'm-big', mime_type: 'application/zip', file_size: WHATSAPP_INBOUND_MEDIA_MAX_BYTES + 1, caption: 'too big' },
    })
    expect(oversizedDoc.media).toBeUndefined()
    expect(oversizedDoc.caption).toBe('too big')

    const body = {
      entry: [{
        changes: [{
          value: {
            messages: [
              // Media-only oversized item is dropped completely.
              { from: '15551110001', id: 'w-big', type: 'document', document: { id: 'm-big', file_size: WHATSAPP_INBOUND_MEDIA_MAX_BYTES + 1 } },
              // Caption + oversized item keeps caption text without the oversized media.
              { from: '15551110001', id: 'w-cap', type: 'image', image: { id: 'm-big2', file_size: WHATSAPP_INBOUND_MEDIA_MAX_BYTES + 1, caption: 'note' } },
            ],
          },
        }],
      }],
    }
    expect(readWhatsappMessages(body)).toEqual([{ from: '15551110001', id: 'w-cap', text: 'note' }])
  })

  it('runs two-step Graph media download with Bearer auth and enforces 48 MiB limits', async () => {
    expect(whatsappMediaInfoUrl('mid/1')).toBe('https://graph.facebook.com/v21.0/mid%2F1')

    const fetchMock = vi.fn<typeof fetch>()
      // Happy path: step 1 metadata -> step 2 bytes
      .mockResolvedValueOnce(jsonResp({ url: 'https://lookaside.fbsbx.com/whatsapp/1', mime_type: 'image/jpeg', file_size: 3 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([10, 20, 30]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } }))
      // Step 1 reports >48 MiB file_size
      .mockResolvedValueOnce(jsonResp({ url: 'https://lookaside.fbsbx.com/whatsapp/big', file_size: WHATSAPP_INBOUND_MEDIA_MAX_BYTES + 1 }))
      // Step 2 Content-Length >48 MiB
      .mockResolvedValueOnce(jsonResp({ url: 'https://lookaside.fbsbx.com/whatsapp/big2' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1]), {
        status: 200,
        headers: { 'Content-Length': String(WHATSAPP_INBOUND_MEDIA_MAX_BYTES + 1) },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await downloadWhatsappMedia('wa-tok', 'm-1')
    expect([...result.bytes]).toEqual([10, 20, 30])
    expect(result.mime).toBe('image/jpeg')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://graph.facebook.com/v21.0/m-1')
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: 'Bearer wa-tok' })
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://lookaside.fbsbx.com/whatsapp/1')
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual({ Authorization: 'Bearer wa-tok' })

    await expect(downloadWhatsappMedia('wa-tok', 'm-big1')).rejects.toThrow(/byte limit/)
    await expect(downloadWhatsappMedia('wa-tok', 'm-big2')).rejects.toThrow(/byte limit/)
  })

  it('converts a parsed WhatsApp message to lazy BotInbound', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ url: 'https://lookaside.fbsbx.com/whatsapp/v' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([5, 6]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const inbound = toWhatsappInbound(
      { from: '15551234567', id: 'w1', text: '', media: { kind: 'voice', mediaId: 'aud-1', mime: 'audio/ogg' } },
      'wa-tok',
    )
    expect(inbound.media?.[0]?.kind).toBe('voice')
    expect(fetchMock).not.toHaveBeenCalled()
    const resolved = await defined(inbound.media?.[0]).resolve()
    expect([...resolved.bytes]).toEqual([5, 6])
  })
})

describe('WhatsApp S2.3 outbound media', () => {
  it('builds upload URL, multipart fields, and image/document message bodies', () => {
    expect(whatsappMediaUploadUrl('pn-1')).toBe('https://graph.facebook.com/v21.0/pn-1/media')
    expect(whatsappMessagesUrl('pn-1')).toBe('https://graph.facebook.com/v21.0/pn-1/messages')
    expect(buildWhatsappMediaUploadFields('image/png')).toEqual({ messaging_product: 'whatsapp', type: 'image/png' })

    expect(buildWhatsappMediaSendBody('15551234567', botMedia('image', 4, 'shot'), 'mid-1')).toEqual({
      messaging_product: 'whatsapp',
      to: '15551234567',
      type: 'image',
      image: { id: 'mid-1', caption: 'shot' },
    })
    expect(buildWhatsappMediaSendBody('15551234567', botMedia('file', 4, 'report'), 'mid-2')).toEqual({
      messaging_product: 'whatsapp',
      to: '15551234567',
      type: 'document',
      document: { id: 'mid-2', filename: 'doc.pdf', caption: 'report' },
    })
    expect(buildWhatsappMediaSendBody('15551234567', botMedia('file', 4), 'mid-3')).toEqual({
      messaging_product: 'whatsapp',
      to: '15551234567',
      type: 'document',
      document: { id: 'mid-3', filename: 'doc.pdf' },
    })
  })

  it('enforces 5 MiB image cap and 100 MiB document cap', () => {
    expect(() => assertWhatsappMediaSize(botMedia('image', 0))).toThrow(/empty/)
    expect(() => assertWhatsappMediaSize(botMedia('image', WHATSAPP_IMAGE_MAX_BYTES))).not.toThrow()
    expect(() => assertWhatsappMediaSize(botMedia('image', WHATSAPP_IMAGE_MAX_BYTES + 1))).toThrow(/byte limit/)

    expect(() => assertWhatsappMediaSize({ kind: 'file', bytes: { byteLength: WHATSAPP_DOCUMENT_MAX_BYTES } as Uint8Array })).not.toThrow()
    expect(() => assertWhatsappMediaSize({ kind: 'file', bytes: { byteLength: WHATSAPP_DOCUMENT_MAX_BYTES + 1 } as Uint8Array })).toThrow(/byte limit/)
  })

  it('uploads multipart media and sends image/document via createWhatsappAdapter.sendMedia', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ id: 'wa-media-9' }))
      .mockResolvedValueOnce(jsonResp({ messages: [{ id: 'wamid.out1' }] }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = createWhatsappAdapter(
      { accessToken: 'wa-tok', phoneNumberId: 'pn-42', verifyToken: 'vt', appSecret: 'sec' },
      { onInbound: () => undefined, onStatus: () => undefined },
    )
    await defined(adapter.sendMedia)('15559990000', botMedia('file', 8, 'summary'))

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://graph.facebook.com/v21.0/pn-42/media')
    const form = fetchMock.mock.calls[0]?.[1]?.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('messaging_product')).toBe('whatsapp')
    expect((form as FormData).get('type')).toBe('application/pdf')
    expect((form as FormData).get('file')).toBeTruthy()
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://graph.facebook.com/v21.0/pn-42/messages')
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: '15559990000',
      type: 'document',
      document: { id: 'wa-media-9', filename: 'doc.pdf', caption: 'summary' },
    })

    // Oversized image rejects before hitting the network.
    await expect(defined(adapter.sendMedia)('15559990000', botMedia('image', WHATSAPP_IMAGE_MAX_BYTES + 1))).rejects.toThrow(/byte limit/)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('WhatsApp S2.4 group chat mention gate & @ stripping', () => {
  it('identifies group JIDs and normalizes JIDs and formatted phone numbers', () => {
    expect(isWhatsappGroupJid('15551234567-1612345678@g.us')).toBe(true)
    expect(isWhatsappGroupJid('15551234567-1612345678')).toBe(true)
    expect(isWhatsappGroupJid('120363012345678901@g.us')).toBe(true)
    expect(isWhatsappGroupJid('15551234567')).toBe(false)

    expect(normalizeWhatsappJid('16505551111@s.whatsapp.net')).toBe('16505551111')
    expect(normalizeWhatsappJid('16505551111:12@s.whatsapp.net')).toBe('16505551111')
    expect(normalizeWhatsappJid('+1 (650) 555-1111')).toBe('16505551111')
  })

  it('extracts mentions from multiple payload shapes and checks bot membership', () => {
    const extracted = extractWhatsappMentions({
      context: { mentions: ['16505551111@s.whatsapp.net', '19998887777@s.whatsapp.net'] },
      mentioned: ['16505551111@s.whatsapp.net'],
      extendedTextMessage: { contextInfo: { mentionedJid: ['17776665555:0@s.whatsapp.net'] } },
    })
    expect(extracted).toEqual([
      '16505551111@s.whatsapp.net',
      '19998887777@s.whatsapp.net',
      '17776665555:0@s.whatsapp.net',
    ])

    expect(isWhatsappBotMentioned(extracted, ['+1 650-555-1111'])).toBe(true)
    expect(isWhatsappBotMentioned(extracted, ['17776665555'])).toBe(true)
    expect(isWhatsappBotMentioned(extracted, ['18880001111'])).toBe(false)
    expect(isWhatsappBotMentioned([], ['16505551111'])).toBe(false)
  })

  it('strips @bot mention segments cleanly without touching emails, other mentions, or newlines', () => {
    expect(stripWhatsappMention('@16505551111 hello world', ['16505551111'])).toBe('hello world')
    expect(stripWhatsappMention('please check @+1 650-555-1111 now', ['16505551111'])).toBe('please check now')
    expect(stripWhatsappMention('@16505551111@s.whatsapp.net status', ['16505551111'])).toBe('status')
    expect(stripWhatsappMention('@16505551111\nline two', ['16505551111'])).toBe('line two')
    expect(stripWhatsappMention('@19998887777 ask @16505551111', ['16505551111'])).toBe('@19998887777 ask')
    expect(stripWhatsappMention('mail user@16505551111.com @16505551111', ['16505551111'])).toBe('mail user@16505551111.com')
    expect(stripWhatsappMention('@16505551111999 hello', ['16505551111'])).toBe('@16505551111999 hello')
  })

  it('gates group messages on bot mention and strips @ segment before returning', () => {
    const body = {
      entry: [{
        changes: [{
          value: {
            metadata: { display_phone_number: '16505551111', phone_number_id: 'pn-999' },
            messages: [
              // Group via `-` suffix JID, bot mentioned -> admitted & @ stripped
              {
                from: '15551234567-1612345678@g.us',
                participant: '15559990001@s.whatsapp.net',
                id: 'w-g1',
                text: { body: '@16505551111 summarize this' },
                context: { mentions: ['16505551111@s.whatsapp.net'] },
              },
              // Group via `-` suffix JID, bot NOT mentioned -> dropped
              {
                from: '15551234567-1612345678@g.us',
                id: 'w-g2',
                text: { body: 'chatter without mention' },
                context: { mentions: ['19998887777@s.whatsapp.net'] },
              },
              // Group via metadata `group_id`, bot mentioned with media -> admitted & @ stripped
              {
                from: '15559990002',
                group_id: '120363012345678901@g.us',
                id: 'w-g3',
                type: 'image',
                image: { id: 'm-gimg', mime_type: 'image/jpeg', caption: '@16505551111' },
                mentioned: ['16505551111@s.whatsapp.net'],
              },
              // Group via metadata `group_id`, only @mention and no media -> dropped after strip
              {
                from: '15559990003',
                group_id: '120363012345678901@g.us',
                id: 'w-g4',
                text: { body: '@16505551111' },
                mentioned: ['16505551111@s.whatsapp.net'],
              },
            ],
          },
        }],
      }],
    }

    expect(readWhatsappMessages(body)).toEqual([
      {
        from: '15551234567-1612345678@g.us',
        id: 'w-g1',
        text: 'summarize this',
        chatId: '15551234567-1612345678@g.us',
        senderId: '15559990001@s.whatsapp.net',
        group: true,
        mentioned: ['16505551111@s.whatsapp.net'],
      },
      {
        from: '15559990002',
        id: 'w-g3',
        text: '',
        chatId: '120363012345678901@g.us',
        senderId: '15559990002',
        group: true,
        mentioned: ['16505551111@s.whatsapp.net'],
        media: { kind: 'image', mediaId: 'm-gimg', mime: 'image/jpeg' },
      },
    ])

    // Explicit options.botNumber works even when webhook omits metadata.
    const noMeta = {
      entry: [{
        changes: [{
          value: {
            messages: [{
              from: '15551234567-1612345678',
              id: 'w-g5',
              text: { body: '@16505552222 ping' },
              mentions: ['16505552222@s.whatsapp.net'],
            }],
          },
        }],
      }],
    }
    expect(readWhatsappMessages(noMeta)).toEqual([])
    expect(readWhatsappMessages(noMeta, { botNumber: '16505552222' })).toEqual([
      {
        from: '15551234567-1612345678',
        id: 'w-g5',
        text: 'ping',
        chatId: '15551234567-1612345678',
        senderId: '15551234567-1612345678',
        group: true,
        mentioned: ['16505552222@s.whatsapp.net'],
      },
    ])
  })
})

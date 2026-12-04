/**
 * Discord and Slack vertical-slice tests: inbound media mapping and size gates
 * (S2.2), outbound multipart/external media uploads (S2.3), and mention
 * detection plus leading mention stripping (S2.4). No live network.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { MEDIA_MAX_BYTES } from '../../src/bots/media.ts'
import type { BotMedia } from '../../src/bots/types.ts'
import {
  DISCORD_API_BASE,
  DISCORD_MEDIA_LIMIT,
  buildDiscordMediaUpload,
  createDiscordAdapter,
  discordMediaKind,
  isDiscordMentioned,
  readDiscordAttachments,
  readDiscordMessage,
  readDiscordReadyUserId,
  stripDiscordLeadingMention,
} from '../../src/bots/adapters/discord.ts'
import {
  SLACK_API_BASE,
  SLACK_MEDIA_LIMIT,
  buildSlackUploadComplete,
  buildSlackUploadInit,
  buildSlackUploadPart,
  createSlackAdapter,
  isSlackMentioned,
  readSlackFiles,
  readSlackMessage,
  readSlackPayloadBotUserId,
  readSlackUploadExternalResult,
  slackMediaKind,
  stripSlackLeadingMention,
} from '../../src/bots/adapters/slack.ts'

/** Unwrap an optional value the test cannot proceed without. */
function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value in the test')
  return value
}

/** Build a sample outbound media fixture. */
function sampleMedia(overrides?: Partial<BotMedia>): BotMedia {
  return {
    kind: 'image',
    filename: 'chart.png',
    mime: 'image/png',
    bytes: new Uint8Array([137, 80, 78, 71]),
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('discord S2.2 inbound media', () => {
  it('classifies MIME types into voice, image, and file', () => {
    expect(discordMediaKind('audio/ogg')).toBe('voice')
    expect(discordMediaKind('audio/ogg; codecs=opus')).toBe('voice')
    expect(discordMediaKind('AUDIO/MPEG')).toBe('voice')
    expect(discordMediaKind('image/png')).toBe('image')
    expect(discordMediaKind('Image/WebP; charset=utf-8')).toBe('image')
    expect(discordMediaKind('application/pdf')).toBe('file')
    expect(discordMediaKind('video/mp4')).toBe('file')
    expect(discordMediaKind('')).toBe('file')
    expect(discordMediaKind(undefined)).toBe('file')
  })

  it('maps attachments, enforces the 48MB gate, and downloads via fetch(url)', async () => {
    const payload = new Uint8Array([1, 2, 3, 4])
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => new Response(payload, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const items = readDiscordAttachments([
      { url: 'https://cdn.discordapp.com/attachments/1/a.png', filename: 'a.png', content_type: 'image/png', size: 128 },
      { url: 'https://cdn.discordapp.com/attachments/1/v.ogg', filename: 'v.ogg', content_type: 'audio/ogg; codecs=opus', size: MEDIA_MAX_BYTES },
      { url: 'https://cdn.discordapp.com/attachments/1/big.bin', filename: 'big.bin', content_type: 'application/octet-stream', size: MEDIA_MAX_BYTES + 1 },
      { url: '', filename: 'empty-url.txt', content_type: 'text/plain', size: 10 },
      { url: 'https://cdn.discordapp.com/attachments/1/doc.pdf', filename: 'doc.pdf', content_type: 'application/pdf', size: 512 },
      null,
    ])

    expect(items).toHaveLength(3)
    expect(items.map(({ kind, mime, filename }) => ({ kind, mime, filename }))).toEqual([
      { kind: 'image', mime: 'image/png', filename: 'a.png' },
      { kind: 'voice', mime: 'audio/ogg', filename: 'v.ogg' },
      { kind: 'file', mime: 'application/pdf', filename: 'doc.pdf' },
    ])

    const resolved = await defined(items[0]).resolve()
    expect(resolved.bytes).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://cdn.discordapp.com/attachments/1/a.png')
  })

  it('rejects resolve() on non-2xx HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404 })))
    const [item] = readDiscordAttachments([
      { url: 'https://cdn.discordapp.com/attachments/1/gone.png', content_type: 'image/png', size: 10 },
    ])
    await expect(defined(item).resolve()).rejects.toThrow(/HTTP 404/)
  })

  it('accepts media-only messages and drops messages when all attachments are oversized', () => {
    const mediaOnly = defined(readDiscordMessage({
      channel_id: 'c1',
      id: 'm1',
      content: '',
      author: { id: 'u1', username: 'alice' },
      attachments: [
        { url: 'https://cdn.discordapp.com/1/photo.jpg', filename: 'photo.jpg', content_type: 'image/jpeg', size: 2048 },
      ],
    }))
    expect(mediaOnly.text).toBe('')
    expect(mediaOnly.media).toHaveLength(1)
    expect(mediaOnly.media?.[0]?.kind).toBe('image')

    const allDropped = readDiscordMessage({
      channel_id: 'c1',
      id: 'm2',
      content: '   ',
      author: { id: 'u1', username: 'alice' },
      attachments: [
        { url: 'https://cdn.discordapp.com/1/huge.zip', filename: 'huge.zip', content_type: 'application/zip', size: MEDIA_MAX_BYTES + 1 },
      ],
    })
    expect(allDropped).toBeUndefined()
  })
})

describe('discord S2.3 outbound media', () => {
  it('builds multipart upload fields with files[0] and payload_json', () => {
    const withCaption = buildDiscordMediaUpload('ch/1', sampleMedia({ caption: 'Look at this' }))
    expect(withCaption.url).toBe(`${DISCORD_API_BASE}/channels/ch%2F1/messages`)
    expect(withCaption.file.field).toBe('files[0]')
    expect(withCaption.file.filename).toBe('chart.png')
    expect(withCaption.file.mime).toBe('image/png')
    expect(JSON.parse(defined(withCaption.fields.payload_json))).toEqual({ content: 'Look at this' })

    const withoutCaption = buildDiscordMediaUpload('c1', sampleMedia())
    expect(JSON.parse(defined(withoutCaption.fields.payload_json))).toEqual({})
  })

  it('enforces the 10MB upload limit', () => {
    const atLimit = buildDiscordMediaUpload('c1', sampleMedia({ bytes: new Uint8Array(DISCORD_MEDIA_LIMIT) }))
    expect(atLimit.file.bytes.byteLength).toBe(DISCORD_MEDIA_LIMIT)

    expect(() => buildDiscordMediaUpload('c1', sampleMedia({ bytes: new Uint8Array(DISCORD_MEDIA_LIMIT + 1) })))
      .toThrow(/10485760|limit/)
  })

  it('posts multipart FormData via adapter.sendMedia and rejects oversized payloads before fetching', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(JSON.stringify({ id: 'msg-1' }), { status: 200 })
    }))

    const handle = createDiscordAdapter(
      { botToken: 'disc-tok' },
      { onInbound: () => {}, onStatus: () => {} },
    )
    const sendMedia = defined(handle.sendMedia)
    await sendMedia('chan-9', sampleMedia({ caption: 'hello media' }))

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(`${DISCORD_API_BASE}/channels/chan-9/messages`)
    expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bot disc-tok')
    const form = calls[0]?.init?.body
    expect(form).toBeInstanceOf(FormData)
    const formData = form as FormData
    expect(JSON.parse(String(formData.get('payload_json')))).toEqual({ content: 'hello media' })
    const uploaded = formData.get('files[0]')
    expect(uploaded).toBeInstanceOf(File)
    expect((uploaded as File).name).toBe('chart.png')
    expect((uploaded as File).type).toBe('image/png')
    expect(new Uint8Array(await (uploaded as File).arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]))

    await expect(sendMedia('chan-9', sampleMedia({ bytes: new Uint8Array(DISCORD_MEDIA_LIMIT + 1) })))
      .rejects.toThrow(/limit/)
    expect(calls).toHaveLength(1)
  })
})

describe('discord S2.4 mentions and leading @ stripping', () => {
  it('reads the bot user id from READY dispatch payloads', () => {
    expect(readDiscordReadyUserId({ v: 10, user: { id: '999001', username: 'pocket' } })).toBe('999001')
    expect(readDiscordReadyUserId({ user: { id: '' } })).toBeUndefined()
    expect(readDiscordReadyUserId({})).toBeUndefined()
    expect(readDiscordReadyUserId(null)).toBeUndefined()
  })

  it('detects whether message.mentions contains the bot user id', () => {
    expect(isDiscordMentioned({ mentions: [{ id: '111' }, { id: '999001' }] }, '999001')).toBe(true)
    expect(isDiscordMentioned({ mentions: [{ id: '111' }] }, '999001')).toBe(false)
    expect(isDiscordMentioned({ mentions: [] }, '999001')).toBe(false)
    expect(isDiscordMentioned({}, '999001')).toBe(false)
    expect(isDiscordMentioned({ mentions: [{ id: '999001' }] }, '')).toBe(false)
  })

  it('strips only a leading <@BOTID> or <@!BOTID> mention', () => {
    expect(stripDiscordLeadingMention('<@999001> hello world', '999001')).toBe('hello world')
    expect(stripDiscordLeadingMention('  <@!999001>   /help  ', '999001')).toBe('/help')
    expect(stripDiscordLeadingMention('hello <@999001>', '999001')).toBe('hello <@999001>')
    expect(stripDiscordLeadingMention('<@111> hello', '999001')).toBe('<@111> hello')
    expect(stripDiscordLeadingMention('<@999001> hello')).toBe('<@999001> hello')
    expect(stripDiscordLeadingMention('<@999001>', '999001')).toBe('')
  })

  it('strips leading bot mention in readDiscordMessage while preserving channel-wide delivery', () => {
    const mentioned = defined(readDiscordMessage({
      channel_id: 'c1',
      id: 'm1',
      content: '<@999001> summarize this',
      author: { id: 'u1', username: 'bob' },
      mentions: [{ id: '999001' }],
    }, '999001'))
    expect(mentioned.text).toBe('summarize this')

    const unmentioned = defined(readDiscordMessage({
      channel_id: 'c1',
      id: 'm2',
      content: 'plain channel message',
      author: { id: 'u1', username: 'bob' },
      mentions: [],
    }, '999001'))
    expect(unmentioned.text).toBe('plain channel message')

    expect(readDiscordMessage({
      channel_id: 'c1',
      id: 'm3',
      content: '<@999001>',
      author: { id: 'u1', username: 'bob' },
    }, '999001')).toBeUndefined()

    const mentionWithAttachment = defined(readDiscordMessage({
      channel_id: 'c1',
      id: 'm4',
      content: '<@999001>',
      author: { id: 'u1', username: 'bob' },
      attachments: [{ url: 'https://cdn.discordapp.com/1/a.png', content_type: 'image/png', size: 100 }],
    }, '999001'))
    expect(mentionWithAttachment.text).toBe('')
    expect(mentionWithAttachment.media).toHaveLength(1)
  })
})

describe('slack S2.2 inbound media', () => {
  it('classifies MIME types into voice, image, and file', () => {
    expect(slackMediaKind('audio/mp4')).toBe('voice')
    expect(slackMediaKind('audio/webm; codecs=opus')).toBe('voice')
    expect(slackMediaKind('image/jpeg')).toBe('image')
    expect(slackMediaKind('IMAGE/PNG')).toBe('image')
    expect(slackMediaKind('application/pdf')).toBe('file')
    expect(slackMediaKind(undefined)).toBe('file')
  })

  it('maps files, enforces the 48MB gate, and downloads with Bearer botToken', async () => {
    const payload = new Uint8Array([9, 8, 7])
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => new Response(payload, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const items = readSlackFiles([
      { url_private_download: 'https://files.slack.com/files-pri/T1/a.png', name: 'a.png', mimetype: 'image/png', size: 100 },
      { url_private_download: 'https://files.slack.com/files-pri/T1/v.m4a', title: 'Voice Note', mimetype: 'audio/mp4', size: SLACK_MEDIA_LIMIT },
      { url_private_download: 'https://files.slack.com/files-pri/T1/huge.bin', name: 'huge.bin', mimetype: 'application/octet-stream', size: SLACK_MEDIA_LIMIT + 1 },
      { name: 'missing-url.txt', mimetype: 'text/plain', size: 5 },
      { url_private_download: 'https://files.slack.com/files-pri/T1/doc.pdf', name: 'doc.pdf', mimetype: 'application/pdf', size: 320 },
    ], 'xoxb-secret')

    expect(items).toHaveLength(3)
    expect(items.map(({ kind, mime, filename }) => ({ kind, mime, filename }))).toEqual([
      { kind: 'image', mime: 'image/png', filename: 'a.png' },
      { kind: 'voice', mime: 'audio/mp4', filename: 'Voice Note' },
      { kind: 'file', mime: 'application/pdf', filename: 'doc.pdf' },
    ])

    const resolved = await defined(items[0]).resolve()
    expect(resolved.bytes).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://files.slack.com/files-pri/T1/a.png')
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: 'Bearer xoxb-secret',
    })
  })

  it('rejects resolve() when botToken is missing or HTTP fails', async () => {
    const [noTokenItem] = readSlackFiles([
      { url_private_download: 'https://files.slack.com/files-pri/T1/a.png', mimetype: 'image/png', size: 10 },
    ])
    await expect(defined(noTokenItem).resolve()).rejects.toThrow(/botToken/)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('denied', { status: 403 })))
    const [forbiddenItem] = readSlackFiles([
      { url_private_download: 'https://files.slack.com/files-pri/T1/a.png', mimetype: 'image/png', size: 10 },
    ], 'xoxb-tok')
    await expect(defined(forbiddenItem).resolve()).rejects.toThrow(/HTTP 403/)
  })

  it('accepts file_share and media-only messages while still filtering edits and bots', () => {
    const fileShare = defined(readSlackMessage({
      event: {
        type: 'message',
        subtype: 'file_share',
        channel: 'C1',
        user: 'U1',
        ts: '1710000000.000200',
        text: '',
        files: [
          { url_private_download: 'https://files.slack.com/files-pri/T1/f.pdf', name: 'f.pdf', mimetype: 'application/pdf', size: 256 },
        ],
      },
    }, { botToken: 'xoxb-tok' }))
    expect(fileShare.text).toBe('')
    expect(fileShare.media).toHaveLength(1)
    expect(fileShare.media?.[0]?.kind).toBe('file')

    expect(readSlackMessage({
      event: { type: 'message', subtype: 'message_changed', channel: 'C1', text: 'edited' },
    })).toBeUndefined()
    expect(readSlackMessage({
      event: { type: 'message', bot_id: 'B1', channel: 'C1', text: 'bot' },
    })).toBeUndefined()
  })
})

describe('slack S2.3 outbound media', () => {
  it('builds external upload init, multipart file part, and completion payloads', () => {
    const media = sampleMedia({ filename: 'report.pdf', mime: 'application/pdf', kind: 'file', caption: 'Monthly report' })
    const init = buildSlackUploadInit(media)
    expect(init.url).toBe(`${SLACK_API_BASE}/files.getUploadURLExternal`)
    expect(new URLSearchParams(init.body).get('filename')).toBe('report.pdf')
    expect(new URLSearchParams(init.body).get('length')).toBe('4')

    const parsed = readSlackUploadExternalResult({
      ok: true,
      upload_url: 'https://files.slack.com/upload/v1/abc',
      file_id: 'F123',
    })
    expect(parsed).toEqual({ uploadUrl: 'https://files.slack.com/upload/v1/abc', fileId: 'F123' })
    expect(() => readSlackUploadExternalResult({ ok: false, error: 'missing_scope' })).toThrow(/missing_scope/)
    expect(() => readSlackUploadExternalResult({ ok: true })).toThrow(/upload_url/)

    const part = buildSlackUploadPart(parsed.uploadUrl, media)
    expect(part.url).toBe('https://files.slack.com/upload/v1/abc')
    expect(part.fields).toEqual({})
    expect(part.file.field).toBe('file')
    expect(part.file.filename).toBe('report.pdf')
    expect(part.file.mime).toBe('application/pdf')

    const complete = buildSlackUploadComplete('C99', 'F123', media)
    expect(complete.url).toBe(`${SLACK_API_BASE}/files.completeUploadExternal`)
    expect(complete.body).toEqual({
      files: [{ id: 'F123', title: 'report.pdf' }],
      channel_id: 'C99',
      initial_comment: 'Monthly report',
    })

    const noCaption = buildSlackUploadComplete('C99', 'F123', sampleMedia())
    expect(noCaption.body).toEqual({
      files: [{ id: 'F123', title: 'chart.png' }],
      channel_id: 'C99',
    })
  })

  it('enforces the 48MB upload limit', () => {
    const atLimit = buildSlackUploadInit(sampleMedia({ bytes: new Uint8Array(SLACK_MEDIA_LIMIT) }))
    expect(new URLSearchParams(atLimit.body).get('length')).toBe(String(SLACK_MEDIA_LIMIT))

    expect(() => buildSlackUploadInit(sampleMedia({ bytes: new Uint8Array(SLACK_MEDIA_LIMIT + 1) })))
      .toThrow(/limit/)
  })

  it('runs the 3-step external upload flow via adapter.sendMedia', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url)
      calls.push({ url: target, init })
      if (target.endsWith('/files.getUploadURLExternal')) {
        return new Response(JSON.stringify({ ok: true, upload_url: 'https://files.slack.com/upload/v1/xyz', file_id: 'F999' }), { status: 200 })
      }
      if (target === 'https://files.slack.com/upload/v1/xyz') {
        return new Response('OK - 4', { status: 200 })
      }
      if (target.endsWith('/files.completeUploadExternal')) {
        return new Response(JSON.stringify({ ok: true, files: [{ id: 'F999' }] }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    }))

    const handle = createSlackAdapter(
      { botToken: 'xoxb-tok', appToken: 'xapp-tok' },
      { onInbound: () => {}, onStatus: () => {} },
    )
    const sendMedia = defined(handle.sendMedia)
    await sendMedia('C42', sampleMedia({ caption: 'see attached' }))

    expect(calls).toHaveLength(3)
    expect(calls[0]?.url).toBe(`${SLACK_API_BASE}/files.getUploadURLExternal`)
    expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer xoxb-tok')
    expect(calls[1]?.url).toBe('https://files.slack.com/upload/v1/xyz')
    expect(calls[1]?.init?.headers).toBeUndefined()
    const form = calls[1]?.init?.body
    expect(form).toBeInstanceOf(FormData)
    const uploaded = (form as FormData).get('file')
    expect(uploaded).toBeInstanceOf(File)
    expect((uploaded as File).name).toBe('chart.png')
    expect(calls[2]?.url).toBe(`${SLACK_API_BASE}/files.completeUploadExternal`)
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      files: [{ id: 'F999', title: 'chart.png' }],
      channel_id: 'C42',
      initial_comment: 'see attached',
    })

    await expect(sendMedia('C42', sampleMedia({ bytes: new Uint8Array(SLACK_MEDIA_LIMIT + 1) })))
      .rejects.toThrow(/limit/)
    expect(calls).toHaveLength(3)
  })

  it('rejects adapter.sendMedia when files.completeUploadExternal returns ok: false', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target.endsWith('/files.getUploadURLExternal')) {
        return new Response(JSON.stringify({ ok: true, upload_url: 'https://files.slack.com/upload/v1/xyz', file_id: 'F999' }), { status: 200 })
      }
      if (target === 'https://files.slack.com/upload/v1/xyz') {
        return new Response('OK - 4', { status: 200 })
      }
      return new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), { status: 200 })
    }))

    const handle = createSlackAdapter(
      { botToken: 'xoxb-tok', appToken: 'xapp-tok' },
      { onInbound: () => {}, onStatus: () => {} },
    )
    await expect(defined(handle.sendMedia)('C_MISSING', sampleMedia())).rejects.toThrow(/channel_not_found/)
  })
})

describe('slack S2.4 mentions and leading @ stripping', () => {
  it('reads the bot user id from event payload authorizations', () => {
    expect(readSlackPayloadBotUserId({ authorizations: [{ user_id: 'U_BOT' }] })).toBe('U_BOT')
    expect(readSlackPayloadBotUserId({ authorizations: [] })).toBeUndefined()
    expect(readSlackPayloadBotUserId({})).toBeUndefined()
  })

  it('detects <@BOTID> mentions in text without prefix collisions', () => {
    expect(isSlackMentioned('hi <@U_BOT> please check', 'U_BOT')).toBe(true)
    expect(isSlackMentioned('<@U_BOT|pocket> ping', 'U_BOT')).toBe(true)
    expect(isSlackMentioned('hi <@U_BOT2>', 'U_BOT')).toBe(false)
    expect(isSlackMentioned('plain message', 'U_BOT')).toBe(false)
    expect(isSlackMentioned('<@U_BOT>', '')).toBe(false)
  })

  it('strips only a leading <@BOTID> or <@BOTID|label> mention', () => {
    expect(stripSlackLeadingMention('<@U_BOT> hello', 'U_BOT')).toBe('hello')
    expect(stripSlackLeadingMention('  <@U_BOT|pocket>   /new  ', 'U_BOT')).toBe('/new')
    expect(stripSlackLeadingMention('hello <@U_BOT>', 'U_BOT')).toBe('hello <@U_BOT>')
    expect(stripSlackLeadingMention('<@U_OTHER> hello', 'U_BOT')).toBe('<@U_OTHER> hello')
    expect(stripSlackLeadingMention('<@U_BOT> hello')).toBe('<@U_BOT> hello')
    expect(stripSlackLeadingMention('<@U_BOT>', 'U_BOT')).toBe('')
  })

  it('strips leading bot mention in readSlackMessage via option or authorizations while keeping channel-wide delivery', () => {
    const withOption = defined(readSlackMessage({
      event: { type: 'message', channel: 'C1', user: 'U1', ts: '1.1', text: '<@U_BOT> status' },
    }, { botUserId: 'U_BOT' }))
    expect(withOption.text).toBe('status')

    const withAuth = defined(readSlackMessage({
      authorizations: [{ user_id: 'U_BOT' }],
      event: { type: 'message', channel: 'C1', user: 'U1', ts: '1.2', text: '<@U_BOT> deploy' },
    }))
    expect(withAuth.text).toBe('deploy')

    const unmentioned = defined(readSlackMessage({
      event: { type: 'message', channel: 'C1', user: 'U1', ts: '1.3', text: 'channel chatter' },
    }, { botUserId: 'U_BOT' }))
    expect(unmentioned.text).toBe('channel chatter')

    expect(readSlackMessage({
      event: { type: 'message', channel: 'C1', user: 'U1', ts: '1.4', text: '<@U_BOT>' },
    }, { botUserId: 'U_BOT' })).toBeUndefined()

    const mentionWithFile = defined(readSlackMessage({
      event: {
        type: 'message',
        channel: 'C1',
        user: 'U1',
        ts: '1.5',
        text: '<@U_BOT>',
        files: [{ url_private_download: 'https://files.slack.com/files-pri/T1/a.png', mimetype: 'image/png', size: 50 }],
      },
    }, { botToken: 'xoxb-tok', botUserId: 'U_BOT' }))
    expect(mentionWithFile.text).toBe('')
    expect(mentionWithFile.media).toHaveLength(1)
  })
})

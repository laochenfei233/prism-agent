/**
 * Telegram adapter media and group-gate logic: the mention gate, the leading
 * mention strip, photo selection, the inbound media mapping with injected-
 * fetch resolve closures, and the outbound upload construction. No live
 * network.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildTelegramMediaUpload,
  pickLargestPhotoSize,
  readTelegramBotIdentity,
  readTelegramFilePath,
  readTelegramMedia,
  readTelegramUpdate,
  stripTelegramLeadingMention,
  telegramAddressesBot,
  telegramApiBase,
  telegramFileBase,
  TELEGRAM_CAPTION_LIMIT,
  TELEGRAM_DOCUMENT_LIMIT,
  TELEGRAM_FILE_DOWNLOAD_LIMIT,
  TELEGRAM_PHOTO_LIMIT,
} from '../../src/bots/adapters/telegram.ts'
import type { TelegramBotIdentity } from '../../src/bots/adapters/telegram.ts'
import type { BotMedia } from '../../src/bots/types.ts'

/** The bot identity the group gate tests run against. */
const IDENTITY: TelegramBotIdentity = { id: '777', username: 'PocketBot' }

/** Unwrap an optional the test cannot proceed without. */
function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value in the test')
  return value
}

/** A media item of the given kind with a one-byte payload. */
function mediaOf(kind: 'image' | 'file', bytes: Uint8Array, caption?: string): BotMedia {
  return { kind, filename: 'item.bin', mime: 'application/octet-stream', bytes, ...(caption !== undefined ? { caption } : {}) }
}

/** A getUpdates message skeleton for one chat type. */
function messageOf(chatType: string | undefined, extra: Record<string, unknown>): Record<string, unknown> {
  return { chat: { id: -100, ...(chatType !== undefined ? { type: chatType } : {}) }, message_id: 6, from: { id: 1, first_name: 'A' }, ...extra }
}

describe('telegram media upload', () => {
  const base = telegramApiBase('tok')

  it('routes images to sendPhoto with the photo field and the caption', () => {
    const upload = buildTelegramMediaUpload(base, 'c1', mediaOf('image', new Uint8Array([1]), '截图'))
    expect(upload.url).toBe(`${base}/sendPhoto`)
    expect(upload.fields).toEqual({ chat_id: 'c1', caption: '截图' })
    expect(upload.file).toMatchObject({ field: 'photo', filename: 'item.bin', mime: 'application/octet-stream' })
  })

  it('routes non-images to sendDocument with the document field and no caption field when absent', () => {
    const upload = buildTelegramMediaUpload(base, 'c2', mediaOf('file', new Uint8Array([1])))
    expect(upload.url).toBe(`${base}/sendDocument`)
    expect(upload.fields).toEqual({ chat_id: 'c2' })
    expect(upload.file.field).toBe('document')
  })

  it('truncates captions past the platform character cap', () => {
    const upload = buildTelegramMediaUpload(base, 'c1', mediaOf('image', new Uint8Array([1]), 'x'.repeat(TELEGRAM_CAPTION_LIMIT + 5)))
    expect(upload.fields.caption).toHaveLength(TELEGRAM_CAPTION_LIMIT)
  })

  it('throws past the photo and document byte caps', () => {
    expect(() => buildTelegramMediaUpload(base, 'c1', mediaOf('image', new Uint8Array(TELEGRAM_PHOTO_LIMIT + 1)))).toThrow(/photo/)
    expect(() => buildTelegramMediaUpload(base, 'c1', mediaOf('file', new Uint8Array(TELEGRAM_DOCUMENT_LIMIT + 1)))).toThrow(/document/)
    expect(() => buildTelegramMediaUpload(base, 'c1', mediaOf('image', new Uint8Array(TELEGRAM_PHOTO_LIMIT)))).not.toThrow()
    expect(() => buildTelegramMediaUpload(base, 'c1', mediaOf('file', new Uint8Array(TELEGRAM_DOCUMENT_LIMIT)))).not.toThrow()
  })
})

describe('telegram mention gate', () => {
  it('detects username mentions, text mentions, replies, and caption mentions', () => {
    expect(telegramAddressesBot({ text: '@pocketbot hello', entities: [{ type: 'mention', offset: 0, length: 10 }] }, IDENTITY)).toBe(true)
    expect(telegramAddressesBot({ text: 'hey', entities: [{ type: 'text_mention', offset: 0, length: 3, user: { id: 777 } }] }, IDENTITY)).toBe(true)
    expect(telegramAddressesBot({ text: 'again', reply_to_message: { from: { id: 777 } } }, IDENTITY)).toBe(true)
    expect(telegramAddressesBot({
      caption: 'look @PocketBot',
      caption_entities: [{ type: 'mention', offset: 5, length: 10 }],
    }, IDENTITY)).toBe(true)
    expect(telegramAddressesBot({ text: '@someone hello', entities: [{ type: 'mention', offset: 0, length: 8 }] }, IDENTITY)).toBe(false)
    expect(telegramAddressesBot({ text: 'plain text' }, IDENTITY)).toBe(false)
    expect(telegramAddressesBot({ text: 'hey', entities: [{ type: 'text_mention', offset: 0, length: 3, user: { id: 1 } }] }, IDENTITY)).toBe(false)
  })

  it('fails the group gate closed without a bot identity and drops channels', () => {
    const group = messageOf('supergroup', { text: 'hello' })
    expect(readTelegramUpdate({ update_id: 1, message: group }, { botToken: 'tok' })).toBeUndefined()
    expect(readTelegramUpdate({ update_id: 2, message: group }, { identity: IDENTITY, botToken: 'tok' })).toBeUndefined()
    expect(readTelegramUpdate({ update_id: 3, message: messageOf('channel', { text: 'post' }) }, { identity: IDENTITY, botToken: 'tok' })).toBeUndefined()
  })

  it('delivers addressed group messages with the mention stripped from the text', () => {
    const mentioned = defined(readTelegramUpdate({
      update_id: 4,
      message: messageOf('group', { text: '@PocketBot run the checks', entities: [{ type: 'mention', offset: 0, length: 10 }] }),
    }, { identity: IDENTITY, botToken: 'tok' }))
    expect(mentioned.text).toBe('run the checks')
    expect(mentioned.chatId).toBe('-100')

    const reply = defined(readTelegramUpdate({
      update_id: 5,
      message: messageOf('group', { text: 'one more time', reply_to_message: { from: { id: 777 } } }),
    }, { identity: IDENTITY, botToken: 'tok' }))
    expect(reply.text).toBe('one more time')
  })
})

describe('stripTelegramLeadingMention', () => {
  it('strips a leading @username segment case-insensitively and leaves other text alone', () => {
    expect(stripTelegramLeadingMention(' @PocketBot run the checks ', 'pocketbot')).toBe('run the checks')
    expect(stripTelegramLeadingMention('@PocketBot', 'PocketBot')).toBe('')
    expect(stripTelegramLeadingMention('hello @PocketBot', 'PocketBot')).toBe('hello @PocketBot')
    expect(stripTelegramLeadingMention('@OtherBot hi', 'PocketBot')).toBe('@OtherBot hi')
    expect(stripTelegramLeadingMention(' hi ', undefined)).toBe('hi')
    expect(stripTelegramLeadingMention(' hi ', '')).toBe('hi')
  })
})

describe('readTelegramMedia', () => {
  it('maps photo, voice, audio, and document entries to inbound media kinds', () => {
    const media = readTelegramMedia({
      photo: [{ file_id: 'p1', file_unique_id: 'pu', width: 100, height: 100 }],
      voice: { file_id: 'v1', file_unique_id: 'vu', mime_type: 'audio/ogg' },
      audio: { file_id: 'a1', file_unique_id: 'au', mime_type: 'audio/mpeg', file_name: 'song.mp3', file_size: 1000 },
      document: { file_id: 'd1', file_unique_id: 'du', mime_type: 'application/pdf', file_name: 'r.pdf' },
    }, 'tok')
    expect(media.map(item => item.kind)).toEqual(['image', 'voice', 'voice', 'file'])
    expect(media[0]).toMatchObject({ mime: 'image/jpeg', filename: 'photo-pu.jpg' })
    expect(media[1]).toMatchObject({ mime: 'audio/ogg', filename: 'voice-vu.ogg' })
    expect(media[2]).toMatchObject({ mime: 'audio/mpeg', filename: 'song.mp3' })
    expect(media[3]).toMatchObject({ mime: 'application/pdf', filename: 'r.pdf' })
    expect(media.every(item => typeof item.resolve === 'function')).toBe(true)
  })

  it('picks the largest photo size by pixel area and ignores malformed entries', () => {
    expect(pickLargestPhotoSize([
      { file_id: 'a', file_unique_id: 'ua', width: 90, height: 90 },
      { file_id: 'b', file_unique_id: 'ub', width: 640, height: 480 },
      'junk',
      { file_id: 'c', file_unique_id: 'uc', width: 1280, height: 720 },
      { width: 9_999_999, height: 9_999_999 },
    ])).toEqual({ fileId: 'c', fileUniqueId: 'uc' })
    expect(pickLargestPhotoSize([])).toBeUndefined()
    expect(pickLargestPhotoSize('nope')).toBeUndefined()
  })

  it('drops items whose declared size passes the getFile download cap', () => {
    const media = readTelegramMedia({
      photo: [{ file_id: 'p1', file_unique_id: 'pu', width: 10, height: 10 }],
      voice: { file_id: 'v1', file_unique_id: 'vu', file_size: TELEGRAM_FILE_DOWNLOAD_LIMIT + 1 },
      document: { file_id: 'd1', file_unique_id: 'du', file_size: TELEGRAM_FILE_DOWNLOAD_LIMIT },
    }, 'tok')
    expect(media.map(item => item.kind)).toEqual(['image', 'file'])
  })

  it('maps nothing for foreign messages and entries without ids', () => {
    expect(readTelegramMedia('not-a-message', 'tok')).toEqual([])
    expect(readTelegramMedia({ document: { file_name: 'unnamed.pdf' } }, 'tok')).toEqual([])
    expect(readTelegramMedia({ photo: 'nope' }, 'tok')).toEqual([])
  })
})

describe('telegram media resolve', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolves bytes through getFile and the file download URL', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, result: { file_id: 'p1', file_path: 'photos/file_1.jpg' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const [item] = readTelegramMedia({ photo: [{ file_id: 'p1', file_unique_id: 'pu', width: 1, height: 1 }] }, 'secret')
    const { bytes } = await defined(item).resolve()
    expect(Array.from(bytes)).toEqual([1, 2, 3])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${telegramApiBase('secret')}/getFile?file_id=p1`)
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${telegramFileBase('secret')}/photos/file_1.jpg`)
  })

  it('throws when getFile grants no file_path and when the download fails', async () => {
    const noPath = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { file_id: 'x' } }), { status: 200 }))
    vi.stubGlobal('fetch', noPath)
    const [photo] = readTelegramMedia({ photo: [{ file_id: 'x', file_unique_id: 'u', width: 1, height: 1 }] }, 't')
    await expect(defined(photo).resolve()).rejects.toThrow('file_path')

    const failing = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, result: { file_path: 'docs/f.pdf' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response('no', { status: 403 }))
    vi.stubGlobal('fetch', failing)
    const [document] = readTelegramMedia({ document: { file_id: 'd', file_unique_id: 'u' } }, 't')
    await expect(defined(document).resolve()).rejects.toThrow('HTTP 403')
  })
})

describe('readTelegramUpdate media path', () => {
  it('accepts a private photo message with the caption as text and lazy media', () => {
    const update = defined(readTelegramUpdate({
      update_id: 11,
      message: {
        chat: { id: 42, type: 'private' },
        message_id: 5,
        from: { id: 99, first_name: 'Chen' },
        photo: [
          { file_id: 'small', file_unique_id: 's1', width: 90, height: 90 },
          { file_id: 'large', file_unique_id: 'l1', width: 1280, height: 960 },
        ],
        caption: ' look ',
      },
    }, { identity: IDENTITY, botToken: 'tok' }))
    expect(update).toMatchObject({ updateId: 11, chatId: '42', senderId: '99', messageId: '5', senderName: 'Chen', text: 'look' })
    expect(update.media).toHaveLength(1)
    expect(update.media?.[0]).toMatchObject({ kind: 'image', mime: 'image/jpeg', filename: 'photo-l1.jpg' })
  })

  it('maps no media and drops media-only updates without a bot token', () => {
    const update = readTelegramUpdate({
      update_id: 12,
      message: messageOf('private', { photo: [{ file_id: 'p', file_unique_id: 'u', width: 1, height: 1 }] }),
    })
    expect(update).toBeUndefined()
  })

  it('keeps plain text updates identical to the legacy narrow', () => {
    const update = defined(readTelegramUpdate({
      update_id: 7,
      message: { chat: { id: 42 }, message_id: 900, from: { id: 99, first_name: 'Chen' }, text: ' hello ' },
    }))
    expect(update).toEqual({ updateId: 7, chatId: '42', senderId: '99', messageId: '900', senderName: 'Chen', text: 'hello' })
    expect(readTelegramUpdate({ update_id: 8, message: { chat: { id: 1 }, from: { is_bot: true }, text: 'x' } })).toBeUndefined()
    expect(readTelegramUpdate({ update_id: 9, message: { chat: { id: 1 } } })).toBeUndefined()
  })
})

describe('telegram identity and file URL', () => {
  it('reads the bot identity from getMe and rejects malformed responses', () => {
    expect(readTelegramBotIdentity({ ok: true, result: { id: 777, username: 'PocketBot' } })).toEqual({ id: '777', username: 'PocketBot' })
    expect(readTelegramBotIdentity({ ok: true, result: { id: 777 } })).toEqual({ id: '777' })
    expect(readTelegramBotIdentity({ ok: true, result: {} })).toBeUndefined()
    expect(readTelegramBotIdentity({ ok: false })).toBeUndefined()
    expect(readTelegramBotIdentity(undefined)).toBeUndefined()
  })

  it('reads the granted file_path and encodes the token into the file base', () => {
    expect(readTelegramFilePath({ ok: true, result: { file_path: 'documents/x.pdf' } })).toBe('documents/x.pdf')
    expect(readTelegramFilePath({ ok: true })).toBeUndefined()
    expect(telegramFileBase('123:a/b')).toBe('https://api.telegram.org/file/bot123%3Aa%2Fb')
  })
})

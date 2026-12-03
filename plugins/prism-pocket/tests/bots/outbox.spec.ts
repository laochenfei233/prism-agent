/**
 * The reply outbox with media, and the media materialization helpers: text
 * and media queue per chat, media degrades to a text notice on channels
 * without `sendMedia`, and files turn into media only when readable and
 * within the cap.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotOutbox, assistantImageRefsOf, assistantTextOf } from '../../src/bots/outbox.ts'
import { guessMime, mediaFallbackText, mediaFromFile, mediaKind, MEDIA_MAX_BYTES } from '../../src/bots/media.ts'
import type { BotHandle, BotMedia } from '../../src/bots/types.ts'

const DIRECTORIES: string[] = []

afterEach(() => {
  for (const directory of DIRECTORIES.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** A tiny media item with the given kind and name. */
function mediaOf(kind: 'image' | 'file', filename: string, caption?: string): BotMedia {
  return { kind, filename, mime: kind === 'image' ? 'image/png' : 'application/pdf', bytes: new Uint8Array([1]), ...(caption !== undefined ? { caption } : {}) }
}

/** One outbox harness: a bound session, a scripted handle, and the sends it saw. */
function harness(handle: Partial<BotHandle>): { outbox: BotOutbox; sends: string[]; media: BotMedia[] } {
  const sends: string[] = []
  const media: BotMedia[] = []
  const full: BotHandle = {
    start: async () => undefined,
    stop: async () => undefined,
    send: async (_chatId, text) => { sends.push(text) },
    ...(handle.sendMedia !== undefined ? { sendMedia: async (_chatId: string, item: BotMedia) => { media.push(item) } } : {}),
    probe: async () => undefined,
  }
  const outbox = new BotOutbox({
    targetOf: sessionId => sessionId === 's1' ? { channel: 'telegram', chatId: 'c1' } : undefined,
    handleOf: () => full,
    warn: () => undefined,
  })
  return { outbox, sends, media }
}

describe('BotOutbox', () => {
  it('drops empty text and unbound sessions', () => {
    const { outbox, sends, media } = harness({})
    outbox.onAssistantText('s1', '   ')
    outbox.onAssistantText('other', 'hello')
    outbox.onAssistantMedia('other', [mediaOf('image', 'a.png')])
    expect(sends).toEqual([])
    expect(media).toEqual([])
  })

  it('delivers text through send and media through sendMedia in order', async () => {
    const { outbox, sends, media } = harness({ sendMedia: async () => undefined })
    outbox.onAssistantText('s1', 'hello')
    outbox.onAssistantMedia('s1', [mediaOf('image', 'a.png')])
    outbox.onAssistantText('s1', 'done')
    await vi.waitFor(() => { expect(media).toHaveLength(1) })
    expect(sends).toEqual(['hello', 'done'])
    expect(media[0]?.filename).toBe('a.png')
  })

  it('degrades media to a text notice when the channel lacks sendMedia', async () => {
    const { outbox, sends, media } = harness({})
    outbox.onAssistantMedia('s1', [mediaOf('file', 'report.pdf', '最终报告')])
    await vi.waitFor(() => { expect(sends).toHaveLength(1) })
    expect(sends[0]).toContain('report.pdf')
    expect(sends[0]).toContain('最终报告')
    expect(media).toEqual([])
  })
})

describe('assistant message extraction', () => {
  it('joins text parts and lists image refs', () => {
    const ref = { attachmentId: 'img-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
    const message = { content: [
      { type: 'text', text: 'a' },
      { type: 'image', attachment: ref },
      { type: 'text', text: 'b' },
      { type: 'image', attachment: 42 },
      'not-an-object',
    ] }
    expect(assistantTextOf(message)).toBe('ab')
    expect(assistantImageRefsOf(message)).toEqual([ref])
    expect(assistantTextOf({ content: 'not-an-array' })).toBe('')
    expect(assistantTextOf(null)).toBe('')
    expect(assistantImageRefsOf({ content: [] })).toEqual([])
  })
})

describe('media helpers', () => {
  it('guesses the MIME type and kind from the filename', () => {
    expect(guessMime('photo.PNG')).toBe('image/png')
    expect(guessMime('report.pdf')).toBe('application/pdf')
    expect(guessMime('no-extension')).toBe('application/octet-stream')
    expect(guessMime('.hidden')).toBe('application/octet-stream')
    expect(mediaKind('image/webp')).toBe('image')
    expect(mediaKind('application/pdf')).toBe('file')
  })

  it('builds the fallback notice with the kind label and caption', () => {
    expect(mediaFallbackText(mediaOf('image', 'a.png'))).toContain('Image')
    expect(mediaFallbackText(mediaOf('file', 'a.pdf', '说明'))).toContain('a.pdf')
    expect(mediaFallbackText(mediaOf('file', 'a.pdf', '说明'))).toContain('说明')
  })

  it('materializes a readable file and refuses unreadable, empty, and oversized ones', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pocket-media-'))
    DIRECTORIES.push(directory)
    const good = join(directory, 'shot.png')
    writeFileSync(good, Buffer.from([1, 2, 3]))
    const media = await mediaFromFile(good, undefined, '截图')
    expect(media).toMatchObject({ kind: 'image', filename: 'shot.png', mime: 'image/png', caption: '截图' })

    const empty = join(directory, 'empty.txt')
    writeFileSync(empty, '')
    expect(await mediaFromFile(empty)).toBeUndefined()
    expect(await mediaFromFile(join(directory, 'missing.txt'))).toBeUndefined()

    const oversized = join(directory, 'big.bin')
    writeFileSync(oversized, Buffer.alloc(MEDIA_MAX_BYTES + 1))
    expect(await mediaFromFile(oversized)).toBeUndefined()
  })
})

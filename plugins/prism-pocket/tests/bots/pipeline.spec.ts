/**
 * The full bot pipeline in composition — supervisor with a scripted adapter,
 * conversations, ask relay, outbox, dedup, store, and the faked host trio —
 * exercising the two-chats two-roles routing, the per-chat dedup key, the
 * media roundtrip, and an approval resolved from the chat.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
// These tests resolve this checkout's facade of `@deepseek-ai/dsh-llm`, whose
// target is its built declarations — not executable. The tests stub the one
// runtime export `binding.ts` uses; the message object itself is never read.
vi.mock('@deepseek-ai/dsh-llm', () => ({
  createUserMessage: (message: { content: unknown; source: unknown }) => message,
}))
import { BotConversations, operatorAuthorized, type PocketAgentView } from '../../src/bots/binding.ts'
import { BotAskRelay } from '../../src/bots/asks.ts'
import { BotOutbox } from '../../src/bots/outbox.ts'
import { BotStore } from '../../src/bots/store.ts'
import { BotSupervisor } from '../../src/bots/supervisor.ts'
import { dedupKey, InboundDedup } from '../../src/bots/shared/dedup.ts'
import { readBotConfig } from '../../src/bots/validate.ts'
import { BOT_ADAPTERS } from '../../src/bots/adapters/index.ts'
import type { AttachmentId, ImageAttachmentRef, FileAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { BotChannelId, BotInbound, BotInboundMedia, BotMedia } from '../../src/bots/types.ts'

/** One fabricated durable image ref. */
function imageRef(name: string): ImageAttachmentRef {
  return { attachmentId: `id-${name}` as AttachmentId, mediaType: 'image/png', bytes: 3, width: 1, height: 1, name }
}

/** One fabricated durable file ref. */
function fileRef(name: string): FileAttachmentRef {
  return { attachmentId: `id-${name}` as AttachmentId, name, bytes: 3 }
}

const DIRECTORIES: string[] = []

afterEach(() => {
  for (const directory of DIRECTORIES.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** One scripted agent. */
interface FakeAgent extends PocketAgentView {
  readonly followup: Mock<(message: unknown) => void>
}

/** What one pipeline test drives, mirroring the plugin's installBots wiring. */
interface Pipeline {
  /** Resolves once the channel is started and enabled. */
  ready: Promise<void>
  deliver(channel: BotChannelId, message: BotInbound): Promise<void>
  store: BotStore
  sentText: string[]
  sentMedia: BotMedia[]
  agents: Map<string, FakeAgent>
  saved: string[]
  createSession(): Promise<string>
  outbox: BotOutbox
  relay: BotAskRelay
}

/**
 * Assemble the pipeline over a real temp store, a scripted Telegram adapter
 * registered through the supervisor's override map, and faked host services.
 */
function pipeline(): Pipeline {
  const directory = mkdtempSync(join(tmpdir(), 'pocket-pipeline-'))
  DIRECTORIES.push(directory)
  const store = new BotStore(join(directory, 'bots.json'))
  store.setConfig(readBotConfig('telegram', { botToken: 't' }))
  const sentText: string[] = []
  const sentMedia: BotMedia[] = []
  const saved: string[] = []
  const agents = new Map<string, FakeAgent>()
  const spawn = (sessionId: string): FakeAgent => {
    const agent: FakeAgent = { id: sessionId, followup: vi.fn<(message: unknown) => void>(), session: {} }
    agents.set(sessionId, agent)
    return agent
  }

  const supervisor = new BotSupervisor(
    { onInbound: () => undefined, onStatus: () => undefined },
    {
      ...BOT_ADAPTERS,
      telegram: () => ({
        start: async () => undefined,
        stop: async () => undefined,
        send: async (_chatId, text) => { sentText.push(text) },
        sendMedia: async (_chatId, media) => { sentMedia.push(media) },
        probe: async () => undefined,
      }),
    },
  )

  const send = async (channel: BotChannelId, chatId: string, text: string): Promise<void> => {
    const handle = supervisor.handle(channel)
    if (handle === undefined) throw new Error(`${channel} is not running`)
    await handle.send(chatId, text)
  }
  const conversations = new BotConversations({
    store,
    sessionController: {
      resolveAgent: async sessionId => {
        const agent = agents.get(sessionId)
        return agent === undefined ? { error: new Error(`session "${sessionId}" is gone`) } : { agent }
      },
      create: async () => ({ sessionId: spawn(`session-${agents.size + 1}`).id }),
    },
    sessions: { flush: async () => true },
    agents: { withoutInitiator: async work => work() },
    attachments: {
      saveImages: async images => images.map(image => {
        saved.push(`image:${image.mediaType}:${image.name ?? ''}`)
        return { ref: imageRef(image.name ?? 'image') }
      }),
      saveFile: async file => {
        saved.push(`file:${file.name ?? ''}`)
        return { ref: fileRef(file.name ?? 'file') }
      },
    },
    hooks: {
      send: async (channel, chatId, text) => { await send(channel, chatId, text) },
      onBound: () => undefined,
    },
  })
  const relay = new BotAskRelay({
    targetOf: sessionId => conversations.targetOf(sessionId),
    authorized: (sessionId, channel, chatId, senderId) => {
      const bound = store.roleBySession(sessionId)
      return bound !== undefined && bound.channel === channel && operatorAuthorized(bound.role, chatId, senderId)
    },
    send: async (channel, chatId, text) => { await send(channel, chatId, text) },
  })
  const outbox = new BotOutbox({
    targetOf: sessionId => conversations.targetOf(sessionId),
    handleOf: channel => supervisor.handle(channel),
    warn: () => undefined,
  })
  const dedup = new InboundDedup()

  const deliver = async (channel: BotChannelId, message: BotInbound): Promise<void> => {
    if (supervisor.handle(channel) === undefined || !store.enabled(channel)) return
    if (message.messageId.length > 0 && !dedup.first(dedupKey(channel, message.chatId, message.messageId))) return
    const bound = store.roleByChat(channel, message.chatId)
    if (bound?.sessionId !== undefined && relay.consume(channel, message.chatId, bound.sessionId, message.senderId, message.text)) return
    await conversations.onInbound(channel, message)
  }

  const ready = (async () => {
    const config = store.config('telegram')
    if (config === undefined) throw new Error('telegram config missing')
    await supervisor.start('telegram', config)
    store.setEnabled('telegram', true)
  })()

  return {
    ready,
    deliver,
    store,
    sentText,
    sentMedia,
    agents,
    saved,
    createSession: async () => spawn(`session-${agents.size + 1}`).id,
    outbox,
    relay,
  }
}

/** One inbound text message. */
function textOf(chatId: string, text: string, senderId = 'op1', messageId = 'm1'): BotInbound {
  return { chatId, senderId, messageId, text }
}

/** One inbound media message whose downloads the test can observe. */
function mediaOf(chatId: string, messageId: string, downloads: string[]): BotInbound {
  const media: BotInboundMedia = {
    kind: 'image',
    mime: 'image/png',
    filename: 'shot.png',
    resolve: async () => { downloads.push('shot.png'); return { bytes: new Uint8Array([1]) } },
  }
  return { chatId, senderId: 'op1', messageId, text: '', media: [media] }
}

/** The content blocks one delivered message carried. */
function deliveredParts(h: Pipeline, sessionId: string): readonly { type: string; text?: string; attachment?: Record<string, unknown> }[] {
  const call = h.agents.get(sessionId)?.followup.mock.calls[0]?.[0]
  const content = typeof call === 'object' && call !== null ? (call as { content?: unknown }).content : undefined
  if (!Array.isArray(content)) return []
  return content.map(part => {
    const record = typeof part === 'object' && part !== null ? (part as Record<string, unknown>) : {}
    return {
      type: String(record.type),
      ...(typeof record.text === 'string' ? { text: record.text } : {}),
      ...(typeof record.attachment === 'object' && record.attachment !== null
        ? { attachment: record.attachment as Record<string, unknown> }
        : {}),
    }
  })
}

describe('bot pipeline composition', () => {
  it('routes two chats to their two roles and replies to the right chat', async () => {
    const h = pipeline()
    await vi.waitFor(() => { expect(h.store.enabled('telegram')).toBe(true) })
    const second = h.store.addRole('telegram', { name: 'review' })
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    h.store.bindRole('telegram', second.id, await h.createSession(), 'chat-2', 'op2')
    await h.deliver('telegram', textOf('chat-1', 'hello default', 'op1', 'm1'))
    await h.deliver('telegram', textOf('chat-2', 'hello review', 'op2', 'm2'))
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
    expect(h.agents.get('session-2')?.followup).toHaveBeenCalledTimes(1)
    h.outbox.onAssistantText('session-1', 'reply one')
    h.outbox.onAssistantText('session-2', 'reply two')
    await vi.waitFor(() => { expect(h.sentText.filter(text => text.startsWith('reply'))).toHaveLength(2) })
    expect(h.sentText).toContain('reply one')
    expect(h.sentText).toContain('reply two')
  })

  it('keeps equal message ids from different chats — the per-chat dedup key', async () => {
    const h = pipeline()
    await vi.waitFor(() => { expect(h.store.enabled('telegram')).toBe(true) })
    const second = h.store.addRole('telegram', {})
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    h.store.bindRole('telegram', second.id, await h.createSession(), 'chat-2', 'op2')
    await h.deliver('telegram', textOf('chat-1', 'one', 'op1', 'same-id'))
    await h.deliver('telegram', textOf('chat-2', 'two', 'op2', 'same-id'))
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
    expect(h.agents.get('session-2')?.followup).toHaveBeenCalledTimes(1)
    // The very same delivery is still a replay.
    await h.deliver('telegram', textOf('chat-1', 'one', 'op1', 'same-id'))
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
  })

  it('round-trips inbound media into the session and outbound media back to the chat', async () => {
    const h = pipeline()
    await vi.waitFor(() => { expect(h.store.enabled('telegram')).toBe(true) })
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    const downloads: string[] = []
    await h.deliver('telegram', mediaOf('chat-1', 'm-media', downloads))
    expect(downloads).toEqual(['shot.png'])
    expect(h.saved).toEqual(['image:image/png:shot.png'])
    const parts = deliveredParts(h, 'session-1')
    expect(parts[1]).toMatchObject({ type: 'image', attachment: { attachmentId: 'id-shot.png' } })
    h.outbox.onAssistantMedia('session-1', [{ kind: 'image', filename: 'shot.png', mime: 'image/png', bytes: new Uint8Array([1]) }])
    await vi.waitFor(() => { expect(h.sentMedia).toHaveLength(1) })
    expect(h.sentMedia[0]?.filename).toBe('shot.png')
  })

  it('resolves an approval from the chat reply through the relay', async () => {
    const h = pipeline()
    await vi.waitFor(() => { expect(h.store.enabled('telegram')).toBe(true) })
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    const next = vi.fn(async () => 'delegated')
    const pending = h.relay.handleApproval('session-1', 'shell', next)
    await vi.waitFor(() => { expect(h.sentText.some(text => text.includes('Approval needed'))).toBe(true) })
    await h.deliver('telegram', textOf('chat-1', 'y', 'op1', 'm-yes'))
    await expect(pending).resolves.toBe('allowed-once')
    expect(next).not.toHaveBeenCalled()
  })
})

/**
 * The binding authority rule and the pairing flow: who may rebind, who may
 * drive, how `/start <code>` pairs one role, how a client-pre-bound session
 * is claimed, and how the legacy alpha bindings keep working. The session
 * trio is faked; the store is real (temp file).
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  BotConversations,
  PAIRING_HINT,
  PAIRING_REJECTED,
  operatorAuthorized,
  type PocketAgentView,
} from '../../src/bots/binding.ts'
import { BotStore } from '../../src/bots/store.ts'
import { readBotConfig } from '../../src/bots/validate.ts'
import type { AttachmentId, ImageAttachmentRef, FileAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { PatrolLike, PatrolTaskView } from '../../src/bots/patrol.ts'
import type { BotInbound, BotInboundMedia, BotRole } from '../../src/bots/types.ts'

/** One patrol scheduler fake the tests can inspect. */
function patrolOf(tasks: Map<string, string>): PatrolLike & { created: string[]; removed: string[] } {
  const created: string[] = []
  const removed: string[] = []
  let next = 0
  return {
    created,
    removed,
    async createForSession(_sessionId, prompt) {
      next += 1
      const id = `schedule-${next}`
      tasks.set(id, prompt)
      created.push(id)
      return { id }
    },
    async listForSession() {
      return [...tasks.entries()].map(([id, title]): PatrolTaskView => ({ id, title }))
    },
    async remove(id) {
      tasks.delete(id)
      removed.push(id)
    },
  }
}

/** One fabricated durable image ref with the fields the block carries. */
function imageRef(name: string): ImageAttachmentRef {
  return { attachmentId: `id-${name}` as AttachmentId, mediaType: 'image/png', bytes: 3, width: 1, height: 1, name }
}

/** One fabricated durable file ref. */
function fileRef(name: string): FileAttachmentRef {
  return { attachmentId: `id-${name}` as AttachmentId, name, bytes: 3 }
}

// These tests resolve this checkout's facade of `@deepseek-ai/dsh-llm`, whose
// target is its built declarations — not executable. The tests stub the one
// runtime export `binding.ts` uses; the message object itself is never read.
vi.mock('@deepseek-ai/dsh-llm', () => ({
  createUserMessage: (message: { content: unknown; source: unknown }) => message,
}))

const DIRECTORIES: string[] = []

afterEach(() => {
  for (const directory of DIRECTORIES.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** One scripted agent. */
interface FakeAgent extends PocketAgentView {
  readonly followup: Mock<(message: unknown) => void>
  readonly interrupt?: Mock<() => Promise<void>>
}

/** Everything one test drives. */
interface Harness {
  conversations: BotConversations
  store: BotStore
  sent: string[]
  bound: string[]
  saved: string[]
  agents: Map<string, FakeAgent>
  /** Create one session through the fake controller and return its id. */
  createSession(): Promise<string>
}

/**
 * Build a conversations module over a real temp store and faked host services.
 * @param options.legacy - hand-write a pre-senderId binding into the store file
 *   first, exactly as alpha builds persisted them, with a live agent behind it.
 * @param options.interruptible - expose an interrupt affordance on created agents.
 * @param options.patrol - the patrol scheduler to mount, when the test needs one.
 */
function harness(options: { legacy?: boolean; interruptible?: boolean; patrol?: PatrolLike } = {}): Harness {
  const directory = mkdtempSync(join(tmpdir(), 'pocket-binding-'))
  DIRECTORIES.push(directory)
  const file = join(directory, 'bots.json')
  let store = new BotStore(file)
  store.setConfig(readBotConfig('telegram', { botToken: 't' }))
  store.setEnabled('telegram', true)
  const sent: string[] = []
  const bound: string[] = []
  const saved: string[] = []
  const agents = new Map<string, FakeAgent>()
  const spawn = (sessionId: string): FakeAgent => {
    const agent: FakeAgent = {
      id: sessionId,
      followup: vi.fn<(message: unknown) => void>(),
      session: {},
      ...(options.interruptible === true ? { interrupt: vi.fn<() => Promise<void>>(async () => undefined) } : {}),
    }
    agents.set(sessionId, agent)
    return agent
  }
  if (options.legacy === true) {
    store.bindRole('telegram', 'telegram-default', 'session-1', 'chat-1', 'op1')
    // Strip the recorded sender identity so the file reads exactly as an alpha build persisted it.
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { bots: Record<string, { roles?: { senderId?: string }[] }> }
    delete raw.bots.telegram?.roles?.[0]?.senderId
    writeFileSync(file, JSON.stringify(raw), 'utf8')
    store = new BotStore(file)
    spawn('session-1')
  }
  const conversations = new BotConversations({
    store,
    sessionController: {
      resolveAgent: async (sessionId: string) => {
        const agent = agents.get(sessionId)
        return agent === undefined ? { error: new Error(`session "${sessionId}" is gone`) } : { agent }
      },
      create: async () => ({ sessionId: spawn(`session-${agents.size + 1}`).id }),
    },
    sessions: { flush: async () => true },
    agents: { withoutInitiator: async work => work() },
    ...(options.patrol !== undefined ? { patrol: options.patrol } : {}),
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
      send: async (_channel, chatId, text) => { sent.push(`${chatId}|${text}`) },
      onBound: (channel, sessionId, chatId) => { bound.push(`${channel}:${sessionId}:${chatId}`) },
    },
  })
  return { conversations, store, sent, bound, saved, agents, createSession: async () => spawn(`session-${agents.size + 1}`).id }
}

/** One inbound message with the defaults a Telegram-like platform carries. */
function inbound(chatId: string, text: string, senderId = 'op1', messageId = 'm1'): BotInbound {
  return { chatId, senderId, messageId, text }
}

/** One inbound media item whose downloads the test can observe. */
function mediaOf(kind: BotInboundMedia['kind'], filename: string, mime?: string, downloads?: string[]): BotInboundMedia {
  return {
    kind,
    ...(mime !== undefined ? { mime } : {}),
    filename,
    resolve: async () => {
      downloads?.push(filename)
      if (filename === 'broken') throw new Error('download failed')
      return { bytes: new Uint8Array([1]) }
    },
  }
}

/** The content blocks one delivered message carried. */
function deliveredParts(h: Harness, sessionId: string): readonly { type: string; text?: string; attachment?: Record<string, unknown> }[] {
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

/** One minimal role for the authority-rule table. */
function roleOf(chatId?: string, senderId?: string): BotRole {
  return {
    id: 'r1',
    ...(chatId !== undefined ? { chatId } : {}),
    ...(senderId !== undefined ? { senderId } : {}),
  }
}

describe('operatorAuthorized', () => {
  it('authorizes the bound chat on legacy and platform-less bindings only', () => {
    expect(operatorAuthorized(undefined, 'c1', 'op1')).toBe(false)
    expect(operatorAuthorized(roleOf('c1'), 'c1', 'op1')).toBe(true)
    expect(operatorAuthorized(roleOf('c1', ''), 'c1', 'op1')).toBe(true)
    expect(operatorAuthorized(roleOf('c1', 'op1'), 'c1', 'op1')).toBe(true)
    expect(operatorAuthorized(roleOf('c1', 'op1'), 'c1', 'other')).toBe(false)
    expect(operatorAuthorized(roleOf('c1', 'op1'), 'c2', 'other')).toBe(false)
  })

  it('recovers the operator across chats by sender match', () => {
    expect(operatorAuthorized(roleOf('c1', 'op1'), 'c2', 'op1')).toBe(true)
    expect(operatorAuthorized(roleOf('c1'), 'c2', 'op1')).toBe(false)
    expect(operatorAuthorized(roleOf('c1', 'op1'), 'c2', '')).toBe(false)
  })
})

describe('BotConversations pairing and authority', () => {
  it('pairs the default role with its own code, rotates it, and records the sender', async () => {
    const h = harness()
    const code = h.store.rolePairingCode('telegram', 'telegram-default')
    await h.conversations.onInbound('telegram', inbound('chat-1', `/start ${code}`, 'op1'))
    expect(h.store.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 'session-1', chatId: 'chat-1', senderId: 'op1' })
    expect(h.sent).toEqual([expect.stringContaining('已配对新会话')])
    expect(h.store.rolePairingCode('telegram', 'telegram-default')).not.toBe(code)
    expect(h.store.consumeRolePairingCode('telegram', code)).toBeUndefined()
  })

  it('pairs a second role from its own chat without touching the default role', async () => {
    const h = harness()
    const added = h.store.addRole('telegram', { name: 'review', persona: '你是评审。' })
    const code = h.store.rolePairingCode('telegram', added.id)
    await h.conversations.onInbound('telegram', inbound('chat-2', `/start ${code}`, 'op2', 'm2'))
    expect(h.store.role('telegram', added.id)).toMatchObject({ sessionId: 'session-1', chatId: 'chat-2', senderId: 'op2' })
    expect(h.store.role('telegram', 'telegram-default')?.sessionId).toBeUndefined()
  })

  it('keeps the client-pre-bound session when the chat claims a never-paired role', async () => {
    const h = harness()
    const added = h.store.addRole('telegram', { name: 'review' })
    h.store.bindRole('telegram', added.id, 'session-0')
    const code = h.store.rolePairingCode('telegram', added.id)
    await h.conversations.onInbound('telegram', inbound('chat-2', `/start ${code}`, 'op2', 'm2'))
    expect(h.store.role('telegram', added.id)).toMatchObject({ sessionId: 'session-0', chatId: 'chat-2', senderId: 'op2' })
    expect(h.sent).toEqual([expect.stringContaining('已接入绑定会话')])
  })

  it('rejects a wrong pairing code and keeps the active one', async () => {
    const h = harness()
    const code = h.store.rolePairingCode('telegram', 'telegram-default')
    await h.conversations.onInbound('telegram', inbound('chat-1', '/start wrong-code', 'op1'))
    expect(h.sent).toEqual([expect.stringContaining(PAIRING_REJECTED)])
    expect(h.store.role('telegram', 'telegram-default')?.sessionId).toBeUndefined()
    expect(h.store.rolePairingCode('telegram', 'telegram-default')).toBe(code)
  })

  it('answers a bare /start and an ordinary message with the pairing hint, never auto-claiming', async () => {
    const h = harness()
    await h.conversations.onInbound('telegram', inbound('chat-1', '/start', 'op1'))
    expect(h.sent).toEqual([expect.stringContaining(PAIRING_HINT)])
    await h.conversations.onInbound('telegram', inbound('chat-1', 'hello', 'op1'))
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1]).toContain(PAIRING_HINT)
    expect(h.store.role('telegram', 'telegram-default')?.sessionId).toBeUndefined()
    expect(h.agents.size).toBe(0)
  })

  it('rejects /new from a foreign sender without advertising /new', async () => {
    const h = harness()
    const sessionId = await h.createSession()
    h.store.bindRole('telegram', 'telegram-default', sessionId, 'chat-1', 'op1')
    await h.conversations.onInbound('telegram', inbound('chat-1', '/new', 'stranger'))
    expect(h.sent).toEqual([expect.stringContaining('已绑定其他会话')])
    expect(h.sent[0]).not.toContain('/new')
    expect(h.store.role('telegram', 'telegram-default')?.sessionId).toBe(sessionId)
  })

  it('lets the operator rebind from another chat via the sender match', async () => {
    const h = harness()
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    await h.conversations.onInbound('telegram', inbound('chat-2', '/new', 'op1'))
    expect(h.store.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 'session-2', chatId: 'chat-2', senderId: 'op1' })
    expect(h.sent).toEqual([expect.stringContaining('已开始新会话')])
  })

  it('forwards the operator and rejects a same-chat foreign sender', async () => {
    const h = harness()
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    await h.conversations.onInbound('telegram', inbound('chat-1', 'hello'))
    expect(h.sent).toEqual([])
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
    await h.conversations.onInbound('telegram', inbound('chat-1', 'yo', 'stranger'))
    expect(h.sent).toEqual([expect.stringContaining('已绑定其他会话')])
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
  })

  it('delivers an authorized cross-chat message into the bound session', async () => {
    const h = harness()
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    await h.conversations.onInbound('telegram', inbound('chat-2', 'recover', 'op1'))
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
    expect(h.sent).toEqual([])
  })

  it('routes each chat to its own role', async () => {
    const h = harness()
    const added = h.store.addRole('telegram', { name: 'review' })
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    h.store.bindRole('telegram', added.id, await h.createSession(), 'chat-2', 'op2')
    await h.conversations.onInbound('telegram', inbound('chat-2', 'hello review', 'op2', 'm2'))
    expect(h.agents.get('session-2')?.followup).toHaveBeenCalledTimes(1)
    expect(h.agents.get('session-1')?.followup).not.toHaveBeenCalled()
    await h.conversations.onInbound('telegram', inbound('chat-1', 'hello default', 'op1', 'm3'))
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
  })

  it('delivers an authorized image as an attachment block', async () => {
    const h = harness()
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    const downloads: string[] = []
    const base = inbound('chat-1', '看这张', 'op1', 'm2')
    await h.conversations.onInbound('telegram', { ...base, media: [mediaOf('image', 'shot.png', 'image/png', downloads)] })
    expect(downloads).toEqual(['shot.png'])
    expect(h.saved).toEqual(['image:image/png:shot.png'])
    const parts = deliveredParts(h, 'session-1')
    expect(parts[0]).toMatchObject({ type: 'text', text: '看这张' })
    expect(parts[1]).toMatchObject({ type: 'image', attachment: { attachmentId: 'id-shot.png', name: 'shot.png' } })
  })

  it('marks voice, survives a failed download, and never resolves media for a foreign chat', async () => {
    const h = harness()
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    const downloads: string[] = []
    const base = inbound('chat-1', '', 'op1', 'm2')
    await h.conversations.onInbound('telegram', {
      ...base,
      media: [mediaOf('voice', 'note.ogg', 'audio/ogg', downloads), mediaOf('file', 'broken', undefined, downloads)],
    })
    expect(downloads).toEqual(['note.ogg', 'broken'])
    const parts = deliveredParts(h, 'session-1')
    expect(parts.some(part => part.type === 'text' && part.text === '[语音消息 · voice message]')).toBe(true)
    expect(parts.some(part => part.type === 'file' && part.attachment?.attachmentId === 'id-note.ogg')).toBe(true)
    expect(parts.some(part => part.type === 'text' && part.text?.includes('未能下载'))).toBe(true)

    const foreign = inbound('chat-9', 'yo', 'stranger', 'm3')
    const foreignDownloads: string[] = []
    await h.conversations.onInbound('telegram', { ...foreign, media: [mediaOf('image', 'lure.png', 'image/png', foreignDownloads)] })
    expect(foreignDownloads).toEqual([])
    expect(h.sent[h.sent.length - 1]).toContain('已绑定其他会话')
  })

  it('lists and clears patrol tasks for the bound session, with the guards intact', async () => {
    const tasks = new Map<string, string>([['schedule-1', 'pocket-patrol: morning check']])
    const patrol = patrolOf(tasks)
    const h = harness({ patrol })
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    await h.conversations.onInbound('telegram', inbound('chat-1', '/patrol'))
    expect(h.sent[0]).toContain('1 个巡检任务')
    await h.conversations.onInbound('telegram', inbound('chat-1', '/patrol off'))
    expect(patrol.removed).toEqual(['schedule-1'])
    expect(h.sent[1]).toContain('已清除 1 个巡检任务')
    await h.conversations.onInbound('telegram', inbound('chat-1', '/patrol'))
    expect(h.sent[2]).toContain('没有定时巡检')
  })

  it('guards /patrol behind the operator rule and the scheduler presence', async () => {
    const none = harness()
    none.store.bindRole('telegram', 'telegram-default', await none.createSession(), 'chat-1', 'op1')
    await none.conversations.onInbound('telegram', inbound('chat-1', '/patrol'))
    expect(none.sent[0]).toContain('定时任务服务')

    const withPatrol = harness({ patrol: patrolOf(new Map()) })
    await withPatrol.conversations.onInbound('telegram', inbound('chat-1', '/patrol'))
    expect(withPatrol.sent[0]).toContain('没有绑定的会话')

    const bound = harness({ patrol: patrolOf(new Map([['schedule-1', 'pocket-patrol: check']])) })
    bound.store.bindRole('telegram', 'telegram-default', await bound.createSession(), 'chat-1', 'op1')
    await bound.conversations.onInbound('telegram', inbound('chat-1', '/patrol', 'stranger'))
    expect(bound.sent[0]).toContain('没有绑定的会话')
    expect(bound.sent).toHaveLength(1)
  })

  it('lets the operator stop the turn from another chat and keeps strangers out', async () => {
    const h = harness({ interruptible: true })
    h.store.bindRole('telegram', 'telegram-default', await h.createSession(), 'chat-1', 'op1')
    await h.conversations.onInbound('telegram', inbound('chat-2', '/stop', 'op1'))
    expect(h.agents.get('session-1')?.interrupt).toHaveBeenCalled()
    expect(h.sent[0]).toContain('已请求中止')
    await h.conversations.onInbound('telegram', inbound('chat-3', '/stop', 'stranger'))
    expect(h.sent[1]).toContain('没有绑定的会话')
    expect(h.agents.get('session-1')?.interrupt).toHaveBeenCalledTimes(1)
  })

  it('keeps chatId-only authority for a legacy binding and tightens it on rebind', async () => {
    const h = harness({ legacy: true })
    expect(h.store.role('telegram', 'telegram-default')?.senderId).toBeUndefined()
    await h.conversations.onInbound('telegram', inbound('chat-1', 'hello', 'anyone'))
    expect(h.agents.get('session-1')?.followup).toHaveBeenCalledTimes(1)
    await h.conversations.onInbound('telegram', inbound('chat-2', 'hello', 'anyone'))
    expect(h.sent[0]).toContain('已绑定其他会话')
    await h.conversations.onInbound('telegram', inbound('chat-1', '/new', 'op1'))
    expect(h.store.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 'session-2', chatId: 'chat-1', senderId: 'op1' })
  })
})

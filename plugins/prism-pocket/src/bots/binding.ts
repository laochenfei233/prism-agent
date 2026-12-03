/**
 * Session binding and delivery: every bot role drives one bound session, and
 * the binding records the operator's sender identity — only that identity
 * (or, on legacy alpha bindings without one, the bound chat) may drive the
 * session, rebind it with `/new`, or answer asks. The sender match also
 * recovers across chats, replacing the old open `/new` recovery path.
 * First binding is explicit: an unbound chat pairs through `/start <code>`
 * with the claim code of one role the Pocket page displays; a role the
 * client pre-bound to a session keeps that session when the chat claims it.
 * Inbound chat text reaches the agent as a `pocket-bot`-sourced user message
 * through the schedule delivery pattern (followup + flush inside
 * `withoutInitiator`).
 *
 * @module @prism/prism-pocket/bots
 */

import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef, ImageMediaType, SaveImageAttachment } from '@deepseek-ai/dsh-attachment/types'
import type { FileAttachmentRef, SaveFileAttachment } from '@deepseek-ai/dsh-attachment/types'
import type { BotChannelId, BotInbound, BotInboundMedia, BotRole } from './types.ts'
import type { BotStore } from './store.ts'
import type { PatrolLike } from './patrol.ts'
import { patrolListText } from './patrol.ts'
import { HELP_TEXT, decideInbound } from './inbox.ts'

/** The image media types the attachment store accepts as images. */
const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

declare module '@deepseek-ai/dsh-llm' {
  // The message source the bot delivery carries; the session log records it.
  interface MessageSourceMap {
    'pocket-bot': { kind: 'pocket-bot' } & ContextFormed
  }
}

/** The live-agent view the bot delivery needs, read structurally. */
export interface PocketAgentView {
  readonly id: string
  followup(message: unknown): void
  readonly session: unknown
  /** Optional abort affordance; present only when the runtime face carries one. */
  interrupt?: () => void | Promise<void>
}

/** The session-controller view the binding needs, read structurally. */
export interface PocketSessionControllerLike {
  resolveAgent(sessionId: string): Promise<{ agent?: PocketAgentView; error?: unknown }>
  create(request?: unknown): Promise<{ sessionId?: string }>
}

/** The sessions view the binding needs, read structurally. */
export interface PocketSessionsLike {
  flush(session: unknown): Promise<boolean>
}

/** The agents registry view the binding needs, read structurally. */
export interface PocketAgentsLike {
  withoutInitiator<T>(work: () => Promise<T>): Promise<T>
}

/** The attachment store view the delivery needs, read structurally. */
export interface PocketAttachmentsLike {
  saveImages(images: readonly SaveImageAttachment[]): Promise<readonly { ref: ImageAttachmentRef }[]>
  saveFile(file: SaveFileAttachment): Promise<{ ref: FileAttachmentRef }>
}

/** What the conversations module reports upward. */
export interface BotConversationsHooks {
  /** Deliver one text to one chat. */
  send(channel: BotChannelId, chatId: string, text: string): Promise<void>
  /** The binding of one channel changed. */
  onBound(channel: BotChannelId, sessionId: string, chatId: string): void
}

/** Dependencies read off the host context. */
export interface BotConversationsDeps {
  readonly store: BotStore
  readonly sessionController: PocketSessionControllerLike
  readonly sessions: PocketSessionsLike
  readonly agents: PocketAgentsLike
  readonly attachments: PocketAttachmentsLike
  /** The patrol scheduler; absent when the host provides no schedule service. */
  readonly patrol?: PatrolLike
  /** Failure reporter for media downloads; optional so tests can omit it. */
  readonly warn?: (detail: string) => void
  readonly hooks: BotConversationsHooks
}

/** Where one session's replies go. */
export interface BotReplyTarget {
  readonly channel: BotChannelId
  readonly chatId: string
}

/**
 * The authority rule: a message is operator-authorized against a role's
 * binding when it comes from the bound chat and the binding carries no
 * sender identity (legacy or platform-less), or when the sender identity
 * matches the recorded one even from a different chat (operator recovery).
 * @param role - the role whose binding is in question, when present.
 * @param chatId - the chat the message arrived in.
 * @param senderId - the sender identity the platform carried (`''` = unknown).
 * @returns whether the sender may drive, rebind, or answer for the binding.
 */
export function operatorAuthorized(role: BotRole | undefined, chatId: string, senderId: string): boolean {
  if (role === undefined) return false
  const operatorScoped = role.senderId !== undefined && role.senderId.length > 0
  if (operatorScoped && senderId.length > 0 && role.senderId === senderId) return true
  return role.chatId === chatId && (!operatorScoped || role.senderId === senderId)
}

/** The bilingual instruction an unbound chat receives: pairing is explicit, never automatic. */
export const PAIRING_HINT = '请先配对：在口袋页面对应角色的卡片获取配对码，然后发送 /start <配对码> · Pair first: get one role\'s code from its Pocket card, then send /start <code>.'

/** The bilingual rejection of a wrong or stale pairing code. */
export const PAIRING_REJECTED = '配对码不正确——请从口袋页面获取最新配对码后重试 · Wrong pairing code — get the current one from the Pocket page and try again.'

/** The bilingual prompt a configured-but-unconfigured channel needs before pairing. */
export const PAIRING_NEEDS_CONFIG = '请先在口袋页面保存该渠道的凭据 · Save this channel\'s credentials on the Pocket page first.'

/** The conversations module: commands, binding, and delivery. */
export class BotConversations {
  private readonly deps: BotConversationsDeps

  /**
   * @param deps - store, host services, and upward hooks.
   */
  constructor(deps: BotConversationsDeps) {
    this.deps = deps
  }

  /** The chat a session's replies go to, when a bot bound it. */
  targetOf(sessionId: string): BotReplyTarget | undefined {
    const found = this.deps.store.roleBySession(sessionId)
    if (found === undefined || found.role.chatId === undefined) return undefined
    if (!this.deps.store.enabled(found.channel)) return undefined
    return { channel: found.channel, chatId: found.role.chatId }
  }

  /**
   * Handle one inbound chat message: commands act, other text forwards.
   * @param channel - the channel the message arrived on.
   * @param message - the normalized inbound message.
   * @returns whether the text was consumed as a command (ask-relay matching runs first, at the caller).
   */
  async onInbound(channel: BotChannelId, message: BotInbound): Promise<boolean> {
    const decision = decideInbound(message.text)
    if (decision.kind === 'help') {
      await this.deps.hooks.send(channel, message.chatId, HELP_TEXT)
      return true
    }
    if (decision.kind === 'new') {
      await this.rebind(channel, message)
      return true
    }
    if (decision.kind === 'stop') {
      await this.stopTurn(channel, message)
      return true
    }
    if (decision.kind === 'pair') {
      await this.pair(channel, message, decision.code)
      return true
    }
    if (decision.kind === 'patrolList') {
      await this.patrol(channel, message, 'list')
      return true
    }
    if (decision.kind === 'patrolOff') {
      await this.patrol(channel, message, 'clear')
      return true
    }
    await this.forward(channel, message)
    return true
  }

  /** Handle every other chat while a bot owns a binding; never advertises `/new` to strangers. */
  async rejectForeignChat(channel: BotChannelId, chatId: string): Promise<void> {
    await this.deps.hooks.send(channel, chatId, '此机器人已绑定其他会话 · This bot is bound to another chat.')
  }

  /**
   * The role one message targets: its bound chat first, then the operator
   * sender recovery across chats.
   */
  private resolveRole(channel: BotChannelId, message: BotInbound): BotRole | undefined {
    const byChat = this.deps.store.roleByChat(channel, message.chatId)
    if (byChat !== undefined) return byChat
    return this.deps.store.roleBySender(channel, message.senderId)
  }

  /**
   * `/new`: create a fresh blank session and bind it to this chat's role.
   * Only the operator may rebind; a channel without a binding is told to
   * pair first.
   * @param channel - the channel the command arrived on.
   * @param message - the inbound message carrying the sender identity.
   */
  async rebind(channel: BotChannelId, message: BotInbound): Promise<void> {
    const role = this.resolveRole(channel, message)
    if (role === undefined || !operatorAuthorized(role, message.chatId, message.senderId)) {
      await this.rejectUnboundOrForeign(channel, message.chatId)
      return
    }
    const created = await this.deps.sessionController.create({})
    const sessionId = created.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      await this.deps.hooks.send(channel, message.chatId, '创建新会话失败 · Failed to create a new session.')
      return
    }
    this.bindTo(channel, role, sessionId, message.chatId, message.senderId)
    await this.deps.hooks.send(channel, message.chatId, `已开始新会话 · Started a new session (${sessionId})`)
  }

  /**
   * `/start <code>`: pair this chat explicitly. A code matching one of the
   * channel's roles binds that role (replacing an existing binding) and the
   * store rotates the code. A role the client already bound to a session but
   * whose chat never claimed keeps that session; otherwise a fresh blank
   * session is created. Bare `/start` or a wrong code gets the hint.
   * @param channel - the channel the command arrived on.
   * @param message - the inbound message carrying the sender identity.
   * @param code - the pairing code argument, when the chat sent one.
   */
  async pair(channel: BotChannelId, message: BotInbound, code?: string): Promise<void> {
    if (code === undefined) {
      await this.deps.hooks.send(channel, message.chatId, PAIRING_HINT)
      return
    }
    if (this.deps.store.entry(channel) === undefined) {
      await this.deps.hooks.send(channel, message.chatId, PAIRING_NEEDS_CONFIG)
      return
    }
    const roleId = this.deps.store.consumeRolePairingCode(channel, code)
    if (roleId === undefined) {
      await this.deps.hooks.send(channel, message.chatId, PAIRING_REJECTED)
      return
    }
    const role = this.deps.store.role(channel, roleId)
    if (role === undefined) {
      await this.deps.hooks.send(channel, message.chatId, PAIRING_REJECTED)
      return
    }
    if (role.sessionId !== undefined && role.chatId === undefined) {
      // The client chose the session; the chat only claims it.
      this.bindTo(channel, role, role.sessionId, message.chatId, message.senderId)
      await this.deps.hooks.send(channel, message.chatId, `已接入绑定会话 · Linked to the chosen session (${role.sessionId})`)
      return
    }
    const created = await this.deps.sessionController.create({})
    const sessionId = created.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      await this.deps.hooks.send(channel, message.chatId, '创建会话失败 · Failed to create a session.')
      return
    }
    this.bindTo(channel, role, sessionId, message.chatId, message.senderId)
    await this.deps.hooks.send(channel, message.chatId, `已配对新会话 · Paired a new session (${sessionId})`)
  }

  /**
   * `/stop`: abort the bound turn when the agent exposes an interrupt, else
   * say so. The operator may stop from another chat via the sender match.
   * @param channel - the channel the command arrived on.
   * @param message - the inbound message carrying the sender identity.
   */
  async stopTurn(channel: BotChannelId, message: BotInbound): Promise<void> {
    const role = this.resolveRole(channel, message)
    if (!operatorAuthorized(role, message.chatId, message.senderId) || role?.sessionId === undefined) {
      await this.deps.hooks.send(channel, message.chatId, '当前没有绑定的会话 · No bound session for this chat.')
      return
    }
    const resolved = await this.deps.sessionController.resolveAgent(role.sessionId)
    const agent = resolved.agent
    if (agent === undefined || typeof agent.interrupt !== 'function') {
      await this.deps.hooks.send(channel, message.chatId, '请在应用内中止当前回合 · Stop the turn from the app.')
      return
    }
    await agent.interrupt()
    await this.deps.hooks.send(channel, message.chatId, '已请求中止 · Stop requested.')
  }

  /**
   * Forward one chat text into the bound session. Foreign senders are
   * rejected; the authorized operator may drive from another chat (replies
   * still return to the bound chat); an unbound channel is never claimed —
   * it is told to pair.
   * @param channel - the channel the message arrived on.
   * @param message - the normalized inbound message.
   */
  async forward(channel: BotChannelId, message: BotInbound): Promise<void> {
    const role = this.resolveRole(channel, message)
    if (role?.sessionId === undefined || !operatorAuthorized(role, message.chatId, message.senderId)) {
      await this.rejectUnboundOrForeign(channel, message.chatId)
      return
    }
    const resolved = await this.deps.sessionController.resolveAgent(role.sessionId)
    if (resolved.agent === undefined) {
      // The bound session is gone; rebind to the operator's current chat.
      const created = await this.deps.sessionController.create({})
      const fresh = created.sessionId
      if (typeof fresh !== 'string' || fresh.length === 0) {
        await this.deps.hooks.send(channel, message.chatId, '会话已失效且无法重建 · The bound session is gone and could not be recreated.')
        return
      }
      this.bindTo(channel, role, fresh, message.chatId, message.senderId)
      await this.deliver(fresh, message)
      return
    }
    await this.deliver(role.sessionId, message)
  }

  /**
   * `/patrol` and `/patrol off`: list or clear the bound session's patrol
   * tasks. Only the operator may; a host without the scheduler says so.
   * @param channel - the channel the command arrived on.
   * @param message - the inbound message carrying the sender identity.
   * @param action - whether to list or clear.
   */
  private async patrol(channel: BotChannelId, message: BotInbound, action: 'list' | 'clear'): Promise<void> {
    const role = this.resolveRole(channel, message)
    if (!operatorAuthorized(role, message.chatId, message.senderId) || role?.sessionId === undefined) {
      await this.deps.hooks.send(channel, message.chatId, '当前没有绑定的会话 · No bound session for this chat.')
      return
    }
    if (this.deps.patrol === undefined) {
      await this.deps.hooks.send(channel, message.chatId, '宿主未提供定时任务服务 · The host provides no scheduler.')
      return
    }
    const tasks = await this.deps.patrol.listForSession(role.sessionId)
    if (action === 'list') {
      await this.deps.hooks.send(channel, message.chatId, patrolListText(tasks))
      return
    }
    for (const task of tasks) await this.deps.patrol.remove(task.id)
    await this.deps.hooks.send(channel, message.chatId,
      tasks.length === 0
        ? '当前没有定时巡检 · No patrol tasks.'
        : `已清除 ${tasks.length} 个巡检任务 · Cleared ${tasks.length} patrol task(s).`)
  }

  /** The unbound and the foreign read differently: only a live binding speaks of another chat. */
  private async rejectUnboundOrForeign(channel: BotChannelId, chatId: string): Promise<void> {
    const claimed = this.deps.store.roles(channel).some(role => role.sessionId !== undefined && role.chatId !== undefined)
    if (claimed) await this.rejectForeignChat(channel, chatId)
    else await this.deps.hooks.send(channel, chatId, PAIRING_HINT)
  }

  /** Persist one binding and report it upward; the store fails loud on conflicts. */
  private bindTo(channel: BotChannelId, role: BotRole, sessionId: string, chatId: string, senderId: string): void {
    this.deps.store.bindRole(channel, role.id, sessionId, chatId, senderId)
    this.deps.hooks.onBound(channel, sessionId, chatId)
  }

  /**
   * Run one followup + flush inside `withoutInitiator`. Media downloads only
   * now — authority has already passed — and each item lands as a durable
   * attachment block; a failed download becomes an inline notice, never a
   * lost turn.
   */
  private async deliver(sessionId: string, message: BotInbound): Promise<void> {
    const resolved = await this.deps.sessionController.resolveAgent(sessionId)
    const agent = resolved.agent
    if (agent === undefined) {
      throw resolved.error instanceof Error ? resolved.error : new Error(`agent for session "${sessionId}" did not resolve`)
    }
    const who = message.senderName === undefined ? '' : `${message.senderName}: `
    const parts: ContentBlock[] = [{ type: 'text', text: `${who}${message.text}` }]
    for (const item of message.media ?? []) {
      try {
        const { bytes } = await item.resolve()
        parts.push(...await this.mediaParts(item, bytes))
      } catch (cause: unknown) {
        const detail = cause instanceof Error ? cause.message : String(cause)
        parts.push({ type: 'text', text: '[一条媒体未能下载 · one media item failed to download]' })
        this.deps.warn?.(`media download failed: ${detail}`)
      }
    }
    const text = createUserMessage({
      content: parts,
      source: { kind: 'pocket-bot' },
    })
    await this.deps.agents.withoutInitiator(async () => {
      agent.followup(text)
      const flushed = await this.deps.sessions.flush(agent.session)
      if (!flushed) throw new Error('Session persistence did not acknowledge the bot message')
    })
  }

  /**
   * Store one inbound media item and produce its content blocks. Images
   * enter the image store when the declared MIME is one it accepts; voice
   * and everything else enter the file store, voice under a marker until a
   * transcriber covers the channel's audio formats.
   * @param item - the inbound media item.
   * @param bytes - the downloaded bytes.
   * @returns the content blocks in message order.
   */
  private async mediaParts(item: BotInboundMedia, bytes: Uint8Array): Promise<readonly ContentBlock[]> {
    const name = item.filename
    if (item.kind === 'image' && item.mime !== undefined && IMAGE_MEDIA_TYPES.includes(item.mime as ImageMediaType)) {
      const [image] = await this.deps.attachments.saveImages([{
        data: bytes,
        mediaType: item.mime as ImageMediaType,
        ...(name !== undefined && name.length > 0 ? { name } : {}),
      }])
      if (image === undefined) throw new Error('the image store returned no reference')
      return [{ type: 'image', attachment: image.ref }]
    }
    const file = await this.deps.attachments.saveFile({
      data: bytes,
      ...(name !== undefined && name.length > 0 ? { name } : {}),
    })
    const marker: ContentBlock[] = item.kind === 'voice' ? [{ type: 'text', text: '[语音消息 · voice message]' }] : []
    return [...marker, { type: 'file', attachment: file.ref }]
  }
}

/** Read the host services the conversations module needs off the context. */
export function readBotHostServices(ctx: Context): {
  sessionController: PocketSessionControllerLike
  sessions: PocketSessionsLike
  agents: PocketAgentsLike
  attachments: PocketAttachmentsLike
} {
  const read = (name: string): unknown => {
    const value: unknown = ctx.get(name)
    if (value === undefined || typeof value !== 'object') {
      throw new Error(`pocket: the ${name} service is required for bot delivery`)
    }
    return value
  }
  return {
    sessionController: read('sessionController') as PocketSessionControllerLike,
    sessions: read('sessions') as PocketSessionsLike,
    agents: read('agents') as PocketAgentsLike,
    attachments: read('attachments') as PocketAttachmentsLike,
  }
}

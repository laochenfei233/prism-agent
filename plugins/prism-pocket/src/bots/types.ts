/**
 * Bot channel contracts shared by the adapters, the supervisor, the store,
 * and the routes. The channel id is the discriminant for every union here.
 *
 * @module @prism/prism-pocket/bots
 */

/**
 * Every bot channel Prism Pocket can connect. Feishu, DingTalk, and WeCom are
 * owned by the upstream CLI connectors and are not bot channels here; the page
 * still lists them as connector cards.
 */
export type BotChannelId =
  | 'telegram'
  | 'discord'
  | 'slack'
  | 'qq'
  | 'wechat'
  | 'whatsapp'

/** Every channel id, in page order. */
export const BOT_CHANNELS: readonly BotChannelId[] = [
  'telegram', 'discord', 'slack', 'qq', 'wechat', 'whatsapp',
]

/** How a channel reaches the agent: outbound connection or public callback. */
export type BotChannelKind = 'outbound' | 'callback'

/** The connection kind of every channel; callback channels need a public URL. */
export const BOT_CHANNEL_KINDS: Readonly<Record<BotChannelId, BotChannelKind>> = {
  telegram: 'outbound',
  discord: 'outbound',
  slack: 'outbound',
  qq: 'outbound',
  wechat: 'callback',
  whatsapp: 'callback',
}

/** Telegram credential: the BotFather token. */
export interface TelegramConfig { readonly botToken: string }

/** Discord credential: the application bot token. */
export interface DiscordConfig { readonly botToken: string }

/** Slack credentials: the bot token plus the Socket Mode app token. */
export interface SlackConfig { readonly botToken: string; readonly appToken: string }

/** QQ open-platform credentials: the app pair from q.qq.com. */
export interface QqConfig { readonly appId: string; readonly clientSecret: string }

/**
 * WeChat Official-Account (公众号或测试号) credentials: the callback pair plus
 * the app pair that mints access tokens for the customer-service send API.
 */
export interface WechatConfig {
  readonly appId: string
  readonly appSecret: string
  readonly token: string
  readonly encodingAesKey: string
}

/** WhatsApp Cloud API credentials. */
export interface WhatsappConfig {
  readonly accessToken: string
  readonly phoneNumberId: string
  readonly verifyToken: string
  readonly appSecret: string
}

/** The config shape of one channel. */
export type BotConfig =
  | { readonly channel: 'telegram'; readonly fields: TelegramConfig }
  | { readonly channel: 'discord'; readonly fields: DiscordConfig }
  | { readonly channel: 'slack'; readonly fields: SlackConfig }
  | { readonly channel: 'qq'; readonly fields: QqConfig }
  | { readonly channel: 'wechat'; readonly fields: WechatConfig }
  | { readonly channel: 'whatsapp'; readonly fields: WhatsappConfig }

/** Names of the secret fields per channel; these are never echoed as values — the route masks every field, and reports only whether a value is stored. The callback-signing tokens count: the list route echoes neither them nor their values. */
export const BOT_SECRET_FIELDS: Readonly<Record<BotChannelId, readonly string[]>> = {
  telegram: ['botToken'],
  discord: ['botToken'],
  slack: ['botToken', 'appToken'],
  qq: ['clientSecret'],
  wechat: ['appSecret', 'encodingAesKey', 'token'],
  whatsapp: ['accessToken', 'appSecret', 'verifyToken'],
}

/** Connection state of one channel, as the page renders it. */
export type BotStatus = 'off' | 'starting' | 'online' | 'error'

/**
 * One role under a channel: a persona plus the session binding that role
 * drives. Credentials stay channel-level, so several roles share one
 * connection and differ only in persona and binding.
 */
export interface BotRole {
  /** Stable role id, unique within its channel. */
  readonly id: string
  /** Display name, when the operator set one. */
  readonly name?: string
  /** Persona text injected into the bound session's system prompt; `''` clears. */
  readonly persona?: string
  /** The bound session, when one exists. */
  readonly sessionId?: string
  /** The chat the role answers in, when a chat claimed it. */
  readonly chatId?: string
  /**
   * The operator sender identity the binding answers to. Bindings recorded by
   * alpha builds carry none (`undefined` = legacy): they keep chatId-only
   * authority, while every new claim records the sender. `''` means the
   * platform supplied no sender id and behaves like legacy.
   */
  readonly senderId?: string
  /** The active claim code of this role; rotated on every successful pairing. */
  readonly pairingCode?: string
}

/** One persisted bot entry: credentials, the switch, and the channel's roles. */
export interface BotEntry {
  readonly config: BotConfig
  readonly enabled: boolean
  /** The channel's roles; the first one receives unbound `/start` pairings. */
  readonly roles: readonly BotRole[]
}

/** The `pocket/bots.json` body. */
export interface BotStoreBody {
  readonly version: 2
  readonly bots: Partial<Record<BotChannelId, BotEntry>>
}

/**
 * One inbound media item. Bytes stay behind `resolve` so the binding
 * downloads only after the chat passes authority — a stranger's message
 * never pulls media through the platform credentials.
 */
export interface BotInboundMedia {
  /** What the item carries; voice degrades to a file without a transcriber. */
  readonly kind: 'image' | 'file' | 'voice'
  /** The declared MIME type, when the platform carries one. */
  readonly mime?: string
  /** The declared filename, when the platform carries one. */
  readonly filename?: string
  /**
   * Fetch the bytes through the adapter's platform credentials.
   * @returns the media bytes.
   */
  readonly resolve: () => Promise<{ readonly bytes: Uint8Array }>
}

/** One inbound chat message, normalized across channels. */
export interface BotInbound {
  /** Platform chat identity, stable per conversation. */
  readonly chatId: string
  /**
   * Platform sender identity, stable per user (`from.id`, `author.id`,
   * `event.user`, open id, staff id, FromUserName). `''` means the platform
   * supplied none on this event path; every authority decision treats `''`
   * as unknown and falls back to the chat identity.
   */
  readonly senderId: string
  /**
   * Platform message identity, stable per message (`message_id`, snowflake
   * id, event `ts`, `MsgId`, WhatsApp message id). `''` when the platform
   * supplies none; empty ids skip replay dedup.
   */
  readonly messageId: string
  /** Display name of the sender, when the platform carries one. */
  readonly senderName?: string
  /** The message text, trimmed and non-empty; empty when the message is media-only. */
  readonly text: string
  /** The message's media items, when the platform carried any. */
  readonly media?: readonly BotInboundMedia[]
}

/** Adapter-facing hooks the supervisor installs. */
export interface BotAdapterHooks {
  /** An inbound chat message arrived. */
  onInbound(message: BotInbound): void
  /** The connection state changed. */
  onStatus(status: BotStatus, detail?: string): void
}

/** One outbound media item, fully materialized for upload. */
export interface BotMedia {
  /** Whether the platform should render it as a picture. */
  readonly kind: 'image' | 'file'
  /** The filename the platform shows. */
  readonly filename: string
  /** The MIME type the upload carries. */
  readonly mime: string
  /** The file bytes. */
  readonly bytes: Uint8Array
  /** The caption text, when the caller supplied one. */
  readonly caption?: string
}

/** One running channel connection. */
export interface BotHandle {
  /** Open the connection; resolves online or throws the failure detail. */
  start(): Promise<void>
  /** Close the connection and stop every timer. */
  stop(): Promise<void>
  /**
   * Deliver one text message to one chat, chunking it to the platform's
   * per-message limit.
   * @param chatId - the platform chat identity from an inbound message.
   * @param text - the text to deliver.
   */
  send(chatId: string, text: string): Promise<void>
  /**
   * Deliver one media item to one chat. Adapters without the affordance
   * leave it undefined; the outbox then degrades to a text notice.
   * @param chatId - the platform chat identity from an inbound message.
   * @param media - the item to upload.
   */
  sendMedia?(chatId: string, media: BotMedia): Promise<void>
  /** Probe the credentials without sending; rejects with the failure detail. */
  probe(): Promise<void>
}

/** Adapter factory contract every channel module exports. */
export type BotAdapterFactory = (config: BotConfig['fields'], hooks: BotAdapterHooks) => BotHandle

/** The callback path of one channel on the webserver (origin root, unauthenticated). */
export function botCallbackPath(channel: BotChannelId): string {
  return `/pocket/bots/${channel}/callback`
}

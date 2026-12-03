/**
 * Bot credential, role, and binding persistence: one JSON body beside the
 * VAPID keys, rewritten atomically on every change with owner-only
 * permissions. Reads never trust the file; entries that no longer validate
 * are dropped, and version-1 bodies migrate to version 2 by folding their
 * channel binding into a default role.
 *
 * @module @prism/prism-pocket/bots
 */

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeJsonFile } from '../atomic-json.ts'
import type { BotChannelId, BotConfig, BotEntry, BotRole, BotStoreBody } from './types.ts'
import { BOT_CHANNELS } from './types.ts'
import { reviveBotConfig } from './validate.ts'
import { timingSafeStringEquals } from './shared/sign.ts'

/** The unambiguous pairing-code alphabet: no 0/O/1/l/I. */
const PAIRING_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'

/** Pairing-code length: eight symbols over thirty-one keep casual guessing infeasible. */
const PAIRING_CODE_LENGTH = 8

/** Generate one pairing code from crypto randomness. */
function generatePairingCode(): string {
  const bytes = randomBytes(PAIRING_CODE_LENGTH)
  let code = ''
  for (const byte of bytes) code += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length]
  return code
}

/** Generate one channel-scoped role id from crypto randomness. */
function generateRoleId(channel: BotChannelId): string {
  return `${channel}-${randomBytes(4).toString('hex')}`
}

/** The id of the role a version-1 body migrates into. */
function defaultRoleId(channel: BotChannelId): string {
  return `${channel}-default`
}

/**
 * Read a store body without trusting it; corrupt or missing yields empty.
 * Version-1 bodies migrate: the channel's binding folds into one default
 * role, and the single top-level pairing code lands on every migrated role
 * (under version 1 it authorized any configured channel, so each inherits
 * it). Entries of a channel this build no longer carries (the retired
 * feishu, dingtalk, and wecom bot channels) are dropped and reported as
 * `purged`, so the caller can rewrite the file without their credentials.
 */
function readBody(file: string): { body: BotStoreBody; purged: boolean; migrated: boolean } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return { body: { version: 2, bots: {} }, purged: false, migrated: false }
    const root = parsed as { bots?: unknown; pairingCode?: unknown }
    if (typeof root.bots !== 'object' || root.bots === null) return { body: { version: 2, bots: {} }, purged: false, migrated: false }
    const legacyCode = typeof root.pairingCode === 'string' && root.pairingCode.length > 0 ? root.pairingCode : undefined
    const bots: Partial<Record<BotChannelId, BotEntry>> = {}
    let purged = false
    let migrated = legacyCode !== undefined
    for (const [channel, value] of Object.entries(root.bots as Record<string, unknown>)) {
      if (!BOT_CHANNELS.includes(channel as BotChannelId)) {
        purged = true
        continue
      }
      const revived = reviveEntry(channel as BotChannelId, value, legacyCode)
      if (revived === undefined) continue
      if (revived.migrated) migrated = true
      bots[channel as BotChannelId] = revived.entry
    }
    return { body: { version: 2, bots }, purged, migrated }
  } catch {
    return { body: { version: 2, bots: {} }, purged: false, migrated: false }
  }
}

/** The outcome of re-validating one persisted channel entry. */
interface RevivedEntry {
  readonly entry: BotEntry
  /** Whether the stored shape predated version 2 or needed repair. */
  readonly migrated: boolean
}

/**
 * Re-validate one persisted channel entry in either shape; enabled defaults
 * false, and a channel always ends with at least one role. A body without a
 * `roles` array reads as version 1 and migrates into a default role.
 */
function reviveEntry(channel: BotChannelId, value: unknown, legacyCode: string | undefined): RevivedEntry | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as { config?: unknown; enabled?: unknown; roles?: unknown; sessionId?: unknown; chatId?: unknown; senderId?: unknown }
  if (typeof candidate.config !== 'object' || candidate.config === null) return undefined
  const configShape = candidate.config as { channel?: unknown; fields?: unknown }
  if (typeof configShape.channel !== 'string') return undefined
  const config = reviveBotConfig(configShape.channel as BotChannelId, configShape.fields)
  if (config === undefined) return undefined
  const enabled = candidate.enabled === true
  if (Array.isArray(candidate.roles)) {
    const roles = candidate.roles
      .map((role: unknown) => reviveRole(role))
      .filter((role: BotRole | undefined): role is BotRole => role !== undefined)
    if (roles.length > 0) return { entry: { config, enabled, roles }, migrated: false }
  }
  // Version-1 shape (or an entry whose roles failed validation): fold the
  // binding into one default role carrying the legacy pairing code.
  const sessionId = stringField(candidate.sessionId)
  const chatId = stringField(candidate.chatId)
  const role: BotRole = {
    id: defaultRoleId(channel),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(chatId !== undefined ? { chatId } : {}),
    ...(typeof candidate.senderId === 'string' ? { senderId: candidate.senderId } : {}),
    ...(legacyCode !== undefined ? { pairingCode: legacyCode } : {}),
  }
  return { entry: { config, enabled, roles: [role] }, migrated: true }
}

/** A persisted non-empty string field, else undefined. */
function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Re-validate one persisted role; a role without a usable id is dropped. */
function reviveRole(value: unknown): BotRole | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as { id?: unknown; name?: unknown; persona?: unknown; sessionId?: unknown; chatId?: unknown; senderId?: unknown; pairingCode?: unknown }
  const id = stringField(candidate.id)
  if (id === undefined) return undefined
  const name = typeof candidate.name === 'string' && candidate.name.length > 0 ? candidate.name : undefined
  const persona = typeof candidate.persona === 'string' ? candidate.persona : undefined
  const sessionId = stringField(candidate.sessionId)
  const chatId = stringField(candidate.chatId)
  // A persisted senderId stays verbatim (including '' — the platform supplied none);
  // anything else reads as legacy, which keeps chatId-only authority.
  const senderId = typeof candidate.senderId === 'string' ? candidate.senderId : undefined
  const pairingCode = stringField(candidate.pairingCode)
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(persona !== undefined ? { persona } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(chatId !== undefined ? { chatId } : {}),
    ...(senderId !== undefined ? { senderId } : {}),
    ...(pairingCode !== undefined ? { pairingCode } : {}),
  }
}

/** The bot store: small, file-backed, synchronous. */
export class BotStore {
  private body: BotStoreBody

  /**
   * @param file - absolute path of the bots JSON file; created on first persist.
   */
  constructor(private readonly file: string) {
    const { body, purged, migrated } = readBody(file)
    this.body = body
    // The retired channels' stored credentials must not linger on disk, and a
    // migrated body must land on disk before a crash loses the old shape.
    if (purged || migrated) this.persist()
  }

  /** The stored entry of one channel, when present. */
  entry(channel: BotChannelId): BotEntry | undefined {
    return this.body.bots[channel]
  }

  /** One channel's roles, in stored order; the first one is the default. */
  roles(channel: BotChannelId): readonly BotRole[] {
    return this.body.bots[channel]?.roles ?? []
  }

  /** One role of one channel, when present. */
  role(channel: BotChannelId, roleId: string): BotRole | undefined {
    return this.roles(channel).find(role => role.id === roleId)
  }

  /** The role one chat is bound to, when any. */
  roleByChat(channel: BotChannelId, chatId: string): BotRole | undefined {
    return this.roles(channel).find(role => role.chatId === chatId)
  }

  /** The role one operator sender identity drives, when any (`''` never matches). */
  roleBySender(channel: BotChannelId, senderId: string): BotRole | undefined {
    if (senderId.length === 0) return undefined
    return this.roles(channel).find(role => role.senderId !== undefined && role.senderId.length > 0 && role.senderId === senderId)
  }

  /** The channel and role one session is bound to, when any. */
  roleBySession(sessionId: string): { readonly channel: BotChannelId; readonly role: BotRole } | undefined {
    for (const channel of BOT_CHANNELS) {
      const role = this.roles(channel).find(entry => entry.sessionId === sessionId)
      if (role !== undefined) return { channel, role }
    }
    return undefined
  }

  /** The stored config of one channel, when present. */
  config(channel: BotChannelId): BotConfig | undefined {
    return this.body.bots[channel]?.config
  }

  /** Whether one channel is enabled. */
  enabled(channel: BotChannelId): boolean {
    return this.body.bots[channel]?.enabled === true
  }

  /**
   * Replace one channel's config, keeping the switch and the roles. A channel
   * with no entry yet gains one default role with a fresh claim code.
   * @param config - the validated config from the PUT route.
   */
  setConfig(config: BotConfig): void {
    const existing = this.body.bots[config.channel]
    const entry: BotEntry = existing ?? { config, enabled: false, roles: [{ id: defaultRoleId(config.channel), pairingCode: generatePairingCode() }] }
    this.body = { version: 2, bots: { ...this.body.bots, [config.channel]: { ...entry, config } } }
    this.persist()
  }

  /**
   * Set one channel's enabled flag; a channel with no config cannot enable.
   * @param channel - the channel to switch.
   * @param enabled - the new switch state.
   * @returns whether the switch was applied.
   */
  setEnabled(channel: BotChannelId, enabled: boolean): boolean {
    const existing = this.body.bots[channel]
    if (existing === undefined) return false
    if (existing.enabled === enabled) return true
    this.body = { version: 2, bots: { ...this.body.bots, [channel]: { ...existing, enabled } } }
    this.persist()
    return true
  }

  /**
   * Bind one role to a session; the chat and operator sender identity update
   * when given and otherwise survive, so a wizard rebind keeps the operator's
   * chat. A session already bound by another role, or an unknown role, fails
   * loud — the callers never double-bind by construction.
   * @param channel - the channel the role belongs to.
   * @param roleId - the role to bind.
   * @param sessionId - the session the role drives.
   * @param chatId - the chat replies go to; omitted keeps the existing one.
   * @param senderId - the operator's platform sender identity; omitted keeps the existing one.
   */
  bindRole(channel: BotChannelId, roleId: string, sessionId: string, chatId?: string, senderId?: string): void {
    const holder = this.roleBySession(sessionId)
    if (holder !== undefined && !(holder.channel === channel && holder.role.id === roleId)) {
      throw new Error(`bots: session "${sessionId}" is already bound by role "${holder.role.id}" on ${holder.channel}`)
    }
    const entry = this.body.bots[channel]
    const role = entry?.roles.find(entry => entry.id === roleId)
    if (entry === undefined || role === undefined) throw new Error(`bots: ${channel} role "${roleId}" does not exist`)
    const updated: BotRole = {
      ...role,
      sessionId,
      ...(chatId !== undefined ? { chatId } : {}),
      ...(senderId !== undefined ? { senderId } : {}),
    }
    this.setEntry(channel, { ...entry, roles: entry.roles.map(entry => (entry.id === roleId ? updated : entry)) })
  }

  /** Clear one role's binding: the role keeps its persona and claim code. */
  unbindRole(channel: BotChannelId, roleId: string): boolean {
    const entry = this.body.bots[channel]
    const role = entry?.roles.find(entry => entry.id === roleId)
    if (entry === undefined || role === undefined) return false
    const cleared: BotRole = {
      id: role.id,
      ...(role.name !== undefined ? { name: role.name } : {}),
      ...(role.persona !== undefined ? { persona: role.persona } : {}),
      ...(role.pairingCode !== undefined ? { pairingCode: role.pairingCode } : {}),
    }
    this.setEntry(channel, { ...entry, roles: entry.roles.map(entry => (entry.id === roleId ? cleared : entry)) })
    return true
  }

  /**
   * Add one role to a channel with a fresh claim code.
   * @param channel - the channel to extend.
   * @param fields - the display name and persona; both optional.
   * @returns the stored role.
   */
  addRole(channel: BotChannelId, fields: { readonly name?: string; readonly persona?: string }): BotRole {
    const entry = this.body.bots[channel]
    const taken = new Set(this.roles(channel).map(role => role.id))
    let id = generateRoleId(channel)
    while (taken.has(id)) id = generateRoleId(channel)
    const role: BotRole = {
      id,
      ...(fields.name !== undefined && fields.name.length > 0 ? { name: fields.name } : {}),
      ...(fields.persona !== undefined ? { persona: fields.persona } : {}),
      pairingCode: generatePairingCode(),
    }
    if (entry === undefined) {
      // A role on an unconfigured channel cannot run; the config route
      // creates the entry, so this path only persists the role for it.
      throw new Error(`bots: ${channel} has no stored config`)
    }
    this.setEntry(channel, { ...entry, roles: [...entry.roles, role] })
    return role
  }

  /**
   * Update one role's display name and persona; fields left undefined keep
   * their value, and `''` clears.
   * @returns whether the role exists.
   */
  updateRole(channel: BotChannelId, roleId: string, fields: { readonly name?: string; readonly persona?: string }): boolean {
    const entry = this.body.bots[channel]
    const role = entry?.roles.find(entry => entry.id === roleId)
    if (entry === undefined || role === undefined) return false
    const name = fields.name !== undefined ? (fields.name.length > 0 ? fields.name : undefined) : role.name
    const persona = fields.persona !== undefined ? (fields.persona.length > 0 ? fields.persona : undefined) : role.persona
    const updated: BotRole = {
      id: role.id,
      ...(name !== undefined ? { name } : {}),
      ...(persona !== undefined ? { persona } : {}),
      ...(role.sessionId !== undefined ? { sessionId: role.sessionId } : {}),
      ...(role.chatId !== undefined ? { chatId: role.chatId } : {}),
      ...(role.senderId !== undefined ? { senderId: role.senderId } : {}),
      ...(role.pairingCode !== undefined ? { pairingCode: role.pairingCode } : {}),
    }
    this.setEntry(channel, { ...entry, roles: entry.roles.map(entry => (entry.id === roleId ? updated : entry)) })
    return true
  }

  /**
   * Remove one role; the last remaining role cannot be removed, because the
   * default role receives unbound pairings and every channel keeps one.
   * @returns whether the role was removed.
   */
  removeRole(channel: BotChannelId, roleId: string): boolean {
    const entry = this.body.bots[channel]
    if (entry === undefined || entry.roles.length <= 1) return false
    if (!entry.roles.some(role => role.id === roleId)) return false
    this.setEntry(channel, { ...entry, roles: entry.roles.filter(role => role.id !== roleId) })
    return true
  }

  /**
   * The active claim code of one role, generating and persisting one when the
   * role carries none.
   * @returns the code to send as `/start <code>` from the operator's chat.
   */
  rolePairingCode(channel: BotChannelId, roleId: string): string {
    const entry = this.body.bots[channel]
    const role = entry?.roles.find(entry => entry.id === roleId)
    if (entry === undefined || role === undefined) throw new Error(`bots: ${channel} role "${roleId}" does not exist`)
    if (role.pairingCode !== undefined && role.pairingCode.length > 0) return role.pairingCode
    const code = generatePairingCode()
    this.setEntry(channel, { ...entry, roles: entry.roles.map(entry => (entry.id === roleId ? { ...role, pairingCode: code } : entry)) })
    return code
  }

  /**
   * Replace one role's claim code with a fresh one.
   * @returns the new code, already persisted.
   */
  rotateRolePairingCode(channel: BotChannelId, roleId: string): string {
    const code = generatePairingCode()
    const entry = this.body.bots[channel]
    const role = entry?.roles.find(entry => entry.id === roleId)
    if (entry === undefined || role === undefined) throw new Error(`bots: ${channel} role "${roleId}" does not exist`)
    this.setEntry(channel, { ...entry, roles: entry.roles.map(entry => (entry.id === roleId ? { ...role, pairingCode: code } : entry)) })
    return code
  }

  /**
   * Consume one pairing attempt against the roles of one channel; a match
   * rotates that role's code so a displayed code can never pair twice.
   * @param channel - the channel the `/start` command arrived on.
   * @param code - the code the chat sent.
   * @returns the matched role's id, or undefined on no match.
   */
  consumeRolePairingCode(channel: BotChannelId, code: string): string | undefined {
    if (code.length === 0) return undefined
    const entry = this.body.bots[channel]
    if (entry === undefined) return undefined
    const matched = entry.roles.find(role => role.pairingCode !== undefined && timingSafeStringEquals(role.pairingCode, code))
    if (matched === undefined) return undefined
    this.rotateRolePairingCode(channel, matched.id)
    return matched.id
  }

  /** Every channel currently enabled, in page order. */
  enabledChannels(): readonly BotChannelId[] {
    return BOT_CHANNELS.filter(channel => this.body.bots[channel]?.enabled === true)
  }

  /** Replace one channel's entry and rewrite the file atomically. */
  private setEntry(channel: BotChannelId, entry: BotEntry): void {
    this.body = { version: 2, bots: { ...this.body.bots, [channel]: entry } }
    this.persist()
  }

  /** Rewrite the file atomically with owner-only permissions. */
  private persist(): void {
    writeJsonFile(this.file, this.body)
  }
}

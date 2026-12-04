/**
 * Bot store and validation: persistence round-trip, strict per-channel
 * validation, masked reads, the revive rules for hand-edited files, the
 * version-1 migration, and the role CRUD with per-role claim codes.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotStore } from '../../src/bots/store.ts'
import { readBotConfig, summarizeConfig, reviveBotConfig, mergeBotConfig, BotConfigError } from '../../src/bots/validate.ts'
import { BOT_CHANNELS, botCallbackPath, type BotChannelId } from '../../src/bots/types.ts'

const DIRECTORIES: string[] = []

afterEach(() => {
  for (const directory of DIRECTORIES.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempStore(): { store: BotStore; file: string } {
  const directory = mkdtempSync(join(tmpdir(), 'pocket-bots-'))
  DIRECTORIES.push(directory)
  const file = join(directory, 'bots.json')
  return { store: new BotStore(file), file }
}

/** Set one telegram config (creating the default role) on a fresh store. */
function configured(store: BotStore, channel: BotChannelId = 'telegram'): void {
  store.setConfig(readBotConfig(channel, channel === 'telegram' ? { botToken: 't' } : minimalConfig(channel)))
}

describe('readBotConfig', () => {
  it('accepts a complete config and normalizes the channel discriminant', () => {
    const config = readBotConfig('telegram', { botToken: ' 123:abc ' })
    expect(config).toEqual({ channel: 'telegram', fields: { botToken: '123:abc' } })
  })

  it('rejects each missing field with the field named', () => {
    expect(() => readBotConfig('slack', { botToken: 'x' })).toThrow(BotConfigError)
    expect(() => readBotConfig('slack', { botToken: 'x', appToken: '' })).toThrow(/appToken/)
    expect(() => readBotConfig('whatsapp', { accessToken: 'a', phoneNumberId: '1', verifyToken: 'v' })).toThrow(/appSecret/)
    expect(() => readBotConfig('wechat', { appId: 'i', appSecret: 's', token: 't' })).toThrow(/encodingAesKey/)
  })

  it('rejects non-object bodies', () => {
    expect(() => readBotConfig('qq', 'nope')).toThrow(BotConfigError)
  })

  it('validates every channel once round-tripped through its own reader', () => {
    for (const channel of BOT_CHANNELS) {
      expect(readBotConfig(channel, minimalConfig(channel))?.channel).toBe(channel)
      expect(reviveBotConfig(channel, minimalConfig(channel))?.channel).toBe(channel)
    }
  })

  it('summarizes fields as set flags only, never values', () => {
    const config = readBotConfig('telegram', { botToken: 'super-secret' })
    expect(summarizeConfig(config)).toEqual([{ name: 'botToken', set: true }])
  })
})

describe('mergeBotConfig', () => {
  it('fills omitted and empty fields from the stored config', () => {
    const stored = readBotConfig('slack', { botToken: 'xoxb-stored', appToken: 'xapp-stored' })
    const merged = mergeBotConfig('slack', { botToken: 'xoxb-new' }, stored)
    expect(merged).toEqual({ channel: 'slack', fields: { botToken: 'xoxb-new', appToken: 'xapp-stored' } })
    const blank = mergeBotConfig('slack', { botToken: ' ', appToken: '' }, stored)
    expect(blank).toEqual({ channel: 'slack', fields: { botToken: 'xoxb-stored', appToken: 'xapp-stored' } })
    const kept = mergeBotConfig('qq', { appId: ' ', clientSecret: '' }, readBotConfig('qq', { appId: 'i', clientSecret: 's' }))
    expect(kept).toEqual({ channel: 'qq', fields: { appId: 'i', clientSecret: 's' } })
  })
})

describe('BotStore', () => {
  it('persists configs, roles, and bindings with owner-only permissions', () => {
    const { store, file } = tempStore()
    configured(store)
    expect(store.setEnabled('telegram', true)).toBe(true)
    store.bindRole('telegram', 'telegram-default', 'session-1', 'chat-1', 'op1')
    expect(store.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 'session-1', chatId: 'chat-1', senderId: 'op1' })
    // Windows does not carry POSIX file modes; the 0600 intent is asserted where it exists.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    const reread = new BotStore(file)
    expect(reread.entry('telegram')).toEqual(store.entry('telegram'))
  })

  it('keeps roles through a config change and refuses to enable an unknown channel', () => {
    const { store } = tempStore()
    store.setConfig(readBotConfig('qq', { appId: 'i', clientSecret: 's' }))
    store.bindRole('qq', 'qq-default', 's1', 'c1', 'staff-1')
    store.setConfig(readBotConfig('qq', { appId: 'i2', clientSecret: 's2' }))
    expect(store.role('qq', 'qq-default')).toMatchObject({ sessionId: 's1', senderId: 'staff-1' })
    expect(store.setEnabled('telegram', true)).toBe(false)
  })

  it('refuses to bind a session another role already holds and preserves chat on a session-only rebind', () => {
    const { store } = tempStore()
    configured(store)
    store.addRole('telegram', { name: 'review' })
    const second = store.roles('telegram')[1]
    if (second === undefined) throw new Error('the added role is missing')
    expect(second.name).toBe('review')
    store.bindRole('telegram', 'telegram-default', 's1', 'c1', 'op1')
    expect(() => store.bindRole('telegram', second.id, 's1')).toThrow(/already bound/)
    // A session-only rebind keeps the chat and operator.
    store.bindRole('telegram', 'telegram-default', 's2')
    expect(store.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 's2', chatId: 'c1', senderId: 'op1' })
    expect(() => store.bindRole('telegram', second.id, 's2')).toThrow(/already bound/)
    expect(() => store.bindRole('telegram', 'missing', 's3')).toThrow(/does not exist/)
  })

  it('unbinds a role and reports the session lookup', () => {
    const { store } = tempStore()
    configured(store)
    store.bindRole('telegram', 'telegram-default', 's1', 'c1', 'op1')
    expect(store.roleBySession('s1')).toEqual({ channel: 'telegram', role: store.role('telegram', 'telegram-default') })
    expect(store.roleByChat('telegram', 'c1')?.id).toBe('telegram-default')
    expect(store.roleBySender('telegram', 'op1')?.id).toBe('telegram-default')
    expect(store.roleBySender('telegram', '')).toBeUndefined()
    expect(store.unbindRole('telegram', 'telegram-default')).toBe(true)
    expect(store.role('telegram', 'telegram-default')).toMatchObject({ id: 'telegram-default' })
    expect(store.role('telegram', 'telegram-default')?.sessionId).toBeUndefined()
    expect(store.roleBySession('s1')).toBeUndefined()
  })

  it('adds roles, clears fields with empty strings, and protects the last role', () => {
    const { store } = tempStore()
    configured(store)
    const added = store.addRole('telegram', { name: 'review', persona: '你是严谨的评审。' })
    expect(added.name).toBe('review')
    expect(added.persona).toBe('你是严谨的评审。')
    expect(added.id).not.toBe('telegram-default')
    expect(store.updateRole('telegram', added.id, { persona: '' })).toBe(true)
    expect(store.role('telegram', added.id)?.persona).toBeUndefined()
    expect(store.updateRole('telegram', added.id, { name: '评审' })).toBe(true)
    expect(store.role('telegram', added.id)?.name).toBe('评审')
    expect(store.updateRole('telegram', 'missing', { name: 'x' })).toBe(false)
    expect(store.removeRole('telegram', 'telegram-default')).toBe(true)
    expect(store.removeRole('telegram', added.id)).toBe(false)
    expect(store.removeRole('telegram', 'missing')).toBe(false)
    expect(() => store.addRole('discord', {})).toThrow(/no stored config/)
  })

  it('reads a legacy binding without senderId back as chatId-only authority', () => {
    const { store, file } = tempStore()
    configured(store)
    store.bindRole('telegram', 'telegram-default', 's1', 'c1', 'op1')
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { bots: Record<string, { roles: { senderId?: string }[] }> }
    delete raw.bots.telegram?.roles[0]?.senderId
    writeRaw(file, raw)
    const reread = new BotStore(file)
    expect(reread.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 's1', chatId: 'c1' })
    expect(reread.role('telegram', 'telegram-default')?.senderId).toBeUndefined()
  })

  it('migrates a version-1 body into a default role carrying the legacy code', () => {
    const { file } = tempStore()
    writeRaw(file, {
      version: 1,
      pairingCode: 'legacy12',
      bots: {
        telegram: { config: { channel: 'telegram', fields: { botToken: 't' } }, enabled: true, sessionId: 's1', chatId: 'c1', senderId: 'op1' },
        qq: { config: { channel: 'qq', fields: { appId: 'i', clientSecret: 's' } }, enabled: false },
      },
    })
    const reread = new BotStore(file)
    const body = JSON.parse(readFileSync(file, 'utf8')) as { version: number; bots: Record<string, unknown> }
    expect(body.version).toBe(2)
    expect(reread.role('telegram', 'telegram-default')).toMatchObject({ sessionId: 's1', chatId: 'c1', senderId: 'op1', pairingCode: 'legacy12' })
    expect(reread.role('qq', 'qq-default')).toMatchObject({ pairingCode: 'legacy12' })
    expect(reread.roleBySession('s1')?.channel).toBe('telegram')
  })

  it('drops entries that no longer validate on read', () => {
    const { store, file } = tempStore()
    store.setConfig(readBotConfig('qq', { appId: 'i', clientSecret: 's' }))
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.bots.qq.config.fields.clientSecret = ''
    writeRaw(file, raw)
    const reread = new BotStore(file)
    expect(reread.entry('qq')).toBeUndefined()
  })

  it('drops a retired connector channel entry and rewrites the file without it', () => {
    const { file } = tempStore()
    writeRaw(file, {
      version: 1,
      bots: {
        telegram: { config: { channel: 'telegram', fields: { botToken: 't' } }, enabled: true },
        feishu: { config: { channel: 'feishu', fields: { appId: 'a', appSecret: 'secret', region: 'feishu' } }, enabled: true },
      },
    })
    const reread = new BotStore(file)
    expect(reread.entry('telegram')).toMatchObject({ enabled: true })
    expect(rawChannels(file)).toEqual(['telegram'])
  })

  it('returns enabled channels in page order', () => {
    const { store } = tempStore()
    for (const channel of ['whatsapp', 'telegram'] as const) {
      store.setConfig(readBotConfig(channel, minimalConfig(channel)))
      store.setEnabled(channel, true)
    }
    expect(store.enabledChannels()).toEqual(['telegram', 'whatsapp'])
  })
})

describe('role pairing codes', () => {
  it('generates an unambiguous code on first read and persists it', () => {
    const { store, file } = tempStore()
    configured(store)
    const first = store.rolePairingCode('telegram', 'telegram-default')
    expect(first).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/u)
    expect(new BotStore(file).rolePairingCode('telegram', 'telegram-default')).toBe(first)
    expect(store.rotateRolePairingCode('telegram', 'telegram-default')).not.toBe(first)
  })

  it('consumes only the channel-matched active code and rotates it away on success', () => {
    const { store } = tempStore()
    configured(store)
    const code = store.rolePairingCode('telegram', 'telegram-default')
    expect(store.consumeRolePairingCode('telegram', '')).toBeUndefined()
    expect(store.consumeRolePairingCode('telegram', 'wrong-code')).toBeUndefined()
    expect(store.consumeRolePairingCode('qq', code)).toBeUndefined()
    expect(store.consumeRolePairingCode('telegram', code)).toBe('telegram-default')
    expect(store.consumeRolePairingCode('telegram', code)).toBeUndefined()
    expect(store.rolePairingCode('telegram', 'telegram-default')).not.toBe(code)
  })
})

describe('callback paths', () => {
  it('are origin-rooted and per-channel', () => {
    expect(botCallbackPath('wechat')).toBe('/pocket/bots/wechat/callback')
    expect(botCallbackPath('whatsapp')).toBe('/pocket/bots/whatsapp/callback')
  })
})

/** Minimal valid fields per channel for store tests. */
function minimalConfig(channel: BotChannelId): unknown {
  const samples: Record<BotChannelId, unknown> = {
    telegram: { botToken: 't' },
    discord: { botToken: 'd' },
    slack: { botToken: 'b', appToken: 'a' },
    qq: { appId: 'i', clientSecret: 's' },
    wechat: { appId: 'i', appSecret: 's', token: 't', encodingAesKey: 'k'.repeat(43) },
    whatsapp: { accessToken: 'a', phoneNumberId: '1', verifyToken: 'v', appSecret: 's' },
  }
  return samples[channel]
}

/** The channel keys the store file currently holds. */
function rawChannels(file: string): string[] {
  const body = JSON.parse(readFileSync(file, 'utf8')) as { bots?: Record<string, unknown> }
  return Object.keys(body.bots ?? {})
}

/** Overwrite the store file with raw JSON, bypassing the store API. */
function writeRaw(file: string, body: unknown): void {
  writeFileSync(file, JSON.stringify(body), 'utf8')
}

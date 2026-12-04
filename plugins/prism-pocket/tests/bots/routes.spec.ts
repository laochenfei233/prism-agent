/**
 * The bots list/action route: no secret value — including the callback-signing
 * tokens — ever appears in a list response, and role management acts through
 * the channel-scoped actions.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotStore } from '../../src/bots/store.ts'
import { BotSupervisor } from '../../src/bots/supervisor.ts'
import { listView, readBotAction, runBotAction, type BotRouteDeps } from '../../src/bots/routes.ts'
import { readBotConfig } from '../../src/bots/validate.ts'

const DIRECTORIES: string[] = []

afterEach(() => {
  for (const directory of DIRECTORIES.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** Route dependencies over a real temp store; no channel ever starts. */
function routeDeps(): BotRouteDeps {
  const directory = mkdtempSync(join(tmpdir(), 'pocket-routes-'))
  DIRECTORIES.push(directory)
  const store = new BotStore(join(directory, 'bots.json'))
  const supervisor = new BotSupervisor({ onInbound: () => undefined, onStatus: () => undefined })
  return { store, supervisor, deliverInbound: async () => undefined, warn: () => undefined }
}

/** Read one channel's role views out of an action response without trusting it. */
function rolesOf(value: unknown, channel: string): readonly { id: string; pairingCode: string; persona?: string; sessionId?: string }[] {
  const bots = typeof value === 'object' && value !== null ? (value as { bots?: unknown }).bots : undefined
  if (!Array.isArray(bots)) return []
  const record = bots.find(entry => typeof entry === 'object' && entry !== null && (entry as { channel?: unknown }).channel === channel)
  const roles = typeof record === 'object' && record !== null ? (record as { roles?: unknown }).roles : undefined
  if (!Array.isArray(roles)) return []
  return roles.flatMap(role => {
    const entry = typeof role === 'object' && role !== null ? (role as Record<string, unknown>) : {}
    const id = typeof entry.id === 'string' ? entry.id : undefined
    const pairingCode = typeof entry.pairingCode === 'string' ? entry.pairingCode : undefined
    if (id === undefined || pairingCode === undefined) return []
    const persona = typeof entry.persona === 'string' ? entry.persona : undefined
    const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId : undefined
    return [{
      id,
      pairingCode,
      ...(persona !== undefined ? { persona } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
    }]
  })
}

describe('listView', () => {
  it('masks every secret, including the callback-signing tokens', () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('wechat', {
      appId: 'plain-app-id', appSecret: 'wechat-app-secret', token: 'wechat-callback-token', encodingAesKey: 'k'.repeat(43),
    }))
    const view = listView(deps).bots.find(bot => bot.channel === 'wechat')
    expect(view?.values).toEqual({ appId: 'plain-app-id' })
    expect(view?.fields).toEqual([
      { name: 'appId', set: true },
      { name: 'appSecret', set: true },
      { name: 'token', set: true },
      { name: 'encodingAesKey', set: true },
    ])
    const body = JSON.stringify(listView(deps))
    expect(body).not.toContain('wechat-callback-token')
    expect(body).not.toContain('wechat-app-secret')
    expect(body).toContain('plain-app-id')
  })

  it('masks the whatsapp secrets too', () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('whatsapp', {
      accessToken: 'whatsapp-access-token', phoneNumberId: '1', verifyToken: 'whatsapp-verify-token', appSecret: 'whatsapp-app-secret',
    }))
    const body = JSON.stringify(listView(deps))
    for (const secret of ['whatsapp-access-token', 'whatsapp-verify-token', 'whatsapp-app-secret']) {
      expect(body).not.toContain(secret)
    }
    expect(listView(deps).bots.find(bot => bot.channel === 'whatsapp')?.values).toEqual({ phoneNumberId: '1' })
  })

  it('exposes each role with a generated claim code for the page to display', () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('telegram', { botToken: 't' }))
    const view = listView(deps).bots.find(bot => bot.channel === 'telegram')
    const roles = view?.roles ?? []
    expect(roles).toHaveLength(1)
    expect(roles[0]?.id).toBe('telegram-default')
    expect(roles[0]?.pairingCode).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/u)
    // An unconfigured channel carries no roles at all.
    expect(listView(deps).bots.find(bot => bot.channel === 'discord')?.roles).toEqual([])
  })
})

describe('role actions', () => {
  it('adds a role with persona, updates and clears it, and lists the values', async () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('telegram', { botToken: 't' }))
    await runBotAction(readBotAction({ channel: 'telegram', action: 'roleAdd', name: '评审', persona: '你是严格的评审。' }), deps)
    const roles = rolesOf(await runBotAction(readBotAction({ channel: 'telegram', action: 'roleUpdate', roleId: 'telegram-default', persona: '' }), deps), 'telegram')
    const added = roles.find(role => role.id !== 'telegram-default')
    expect(added?.persona).toBe('你是严格的评审。')
    expect(roles.find(role => role.id === 'telegram-default')?.persona).toBeUndefined()
  })

  it('binds and unbinds a session, refusing one another role already holds', async () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('telegram', { botToken: 't' }))
    await runBotAction(readBotAction({ channel: 'telegram', action: 'roleAdd' }), deps)
    await runBotAction(readBotAction({ channel: 'telegram', action: 'bindSession', roleId: 'telegram-default', sessionId: 's1' }), deps)
    const unbound = rolesOf(await runBotAction(readBotAction({ channel: 'telegram', action: 'bindSession', roleId: 'telegram-default', sessionId: '' }), deps), 'telegram')
    expect(unbound.find(role => role.id === 'telegram-default')?.sessionId).toBeUndefined()
    await runBotAction(readBotAction({ channel: 'telegram', action: 'bindSession', roleId: 'telegram-default', sessionId: 's2' }), deps)
    // A second role cannot bind the session the default role now holds.
    const roles = rolesOf(listView(deps), 'telegram')
    const second = roles.find(role => role.id !== 'telegram-default')
    expect(second).toBeDefined()
    await expect(runBotAction(readBotAction({ channel: 'telegram', action: 'bindSession', roleId: second?.id, sessionId: 's2' }), deps))
      .rejects.toThrow(/already bound/)
  })

  it('creates a patrol task on the bound session and guards the prerequisites', async () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('telegram', { botToken: 't' }))
    const created: { sessionId: string; prompt: string; timing: unknown }[] = []
    const patrol = {
      createForSession: async (sessionId: string, prompt: string, timing: unknown) => {
        created.push({ sessionId, prompt, timing })
        return { id: 'schedule-1' }
      },
      listForSession: async () => [],
      remove: async () => undefined,
    }
    const withPatrol = { ...deps, patrol }
    await runBotAction(readBotAction({ channel: 'telegram', action: 'bindSession', roleId: 'telegram-default', sessionId: 's1' }), withPatrol)
    const response = await runBotAction(readBotAction({
      channel: 'telegram', action: 'patrolCreate', roleId: 'telegram-default',
      prompt: ' 逐日检查构建 ', timing: { kind: 'daily', daily: { time: '09:00:00', time_zone: 'UTC' } },
    }), withPatrol)
    expect(created).toEqual([{ sessionId: 's1', prompt: '逐日检查构建', timing: { kind: 'daily', daily: { time: '09:00:00', time_zone: 'UTC' } } }])
    expect((response as { created?: unknown }).created).toBe('schedule-1')
    // An unbound role and a missing scheduler fail loud.
    await runBotAction(readBotAction({ channel: 'telegram', action: 'roleAdd' }), withPatrol)
    const roles = rolesOf(listView(withPatrol), 'telegram')
    const second = roles.find(role => role.id !== 'telegram-default')
    if (second === undefined) throw new Error('the added role is missing')
    await expect(runBotAction(readBotAction({ channel: 'telegram', action: 'patrolCreate', roleId: second.id, prompt: 'x', timing: { kind: 'cron' } }), withPatrol))
      .rejects.toThrow(/no bound session/)
    await expect(runBotAction(readBotAction({ channel: 'telegram', action: 'patrolCreate', roleId: 'telegram-default', prompt: 'x', timing: { kind: 'daily' } }), deps))
      .rejects.toThrow(/no scheduler/)
    expect(() => readBotAction({ channel: 'telegram', action: 'patrolCreate', roleId: 'telegram-default', prompt: 'x', timing: { kind: 'nope' } })).toThrow(/timing\.kind/)
  })

  it('rotates one role claim code and refuses to remove the last role', async () => {
    const deps = routeDeps()
    deps.store.setConfig(readBotConfig('telegram', { botToken: 't' }))
    const before = rolesOf(listView(deps), 'telegram')[0]?.pairingCode ?? ''
    const after = rolesOf(await runBotAction(readBotAction({ channel: 'telegram', action: 'rotatePairing', roleId: 'telegram-default' }), deps), 'telegram')[0]?.pairingCode ?? ''
    expect(after).not.toBe(before)
    await expect(runBotAction(readBotAction({ channel: 'telegram', action: 'roleRemove', roleId: 'telegram-default' }), deps))
      .rejects.toThrow(/last role/)
  })

  it('still rejects unknown channels, unknown actions, and non-object bodies', () => {
    expect(() => readBotAction({ channel: 'nope', action: 'start' })).toThrow(/unknown channel/)
    expect(() => readBotAction({ channel: 'telegram', action: 'boom' })).toThrow(/unknown action/)
    expect(() => readBotAction('x')).toThrow(/JSON body/)
    expect(() => readBotAction({ channel: 'telegram', action: 'roleUpdate' })).toThrow(/roleId/)
    expect(() => readBotAction({ channel: 'telegram', action: 'roleAdd', persona: 'x'.repeat(4001) })).toThrow(/4000/)
  })
})

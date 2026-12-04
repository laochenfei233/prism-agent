/**
 * The bind wizard's pure logic: the step machine, patrol timing bodies,
 * persona diffing, and the submit orchestration's call sequence.
 *
 * @module @prism/prism-pocket/tests/client
 */

import { describe, expect, it, vi } from 'vitest'
import {
  patrolTimingOf,
  personaChanged,
  runBindSubmit,
  wizardStepOf,
  type BindSubmitInput,
  type WizardStep,
} from '../../src/client/bind-wizard-logic.ts'
import type { BotRoleView } from '../../src/client/wire.ts'

/** One stored role with a persona. */
function roleOf(id: string, persona?: string): BotRoleView {
  return { id, pairingCode: 'code1234', ...(persona !== undefined ? { persona } : {}) }
}

/** A submit input with defaults a test can override per field. */
function inputOf(fields: Partial<BindSubmitInput> & Pick<BindSubmitInput, 'sessionId'>): BindSubmitInput {
  return {
    channel: 'telegram',
    roles: [roleOf('telegram-default', 'stored persona')],
    creatingRole: false,
    persona: '',
    patrolOn: false,
    patrolPrompt: '',
    patrolPreset: 'daily',
    patrolTime: '09:00',
    patrolCron: '0 9 * * *',
    zone: 'Asia/Shanghai',
    ...fields,
  }
}

describe('wizardStepOf', () => {
  it('walks session, channel, role, details in order', () => {
    const cases: readonly [string | undefined, string | undefined, string | undefined, string | undefined, boolean, WizardStep][] = [
      [undefined, undefined, undefined, undefined, false, 'session'],
      ['s1', 's1', undefined, undefined, false, 'channel'],
      ['s1', 's1', 'telegram', undefined, false, 'role'],
      ['s1', 's1', 'telegram', undefined, true, 'details'],
      ['s1', 's1', 'telegram', 'telegram-default', false, 'details'],
      [undefined, 'picked', undefined, undefined, false, 'channel'],
    ]
    for (const [preset, sessionId, channel, roleId, creating, step] of cases) {
      expect(wizardStepOf(preset, sessionId, channel, roleId, creating)).toBe(step)
    }
  })
})

describe('patrolTimingOf', () => {
  it('builds each preset for the given zone', () => {
    expect(patrolTimingOf('daily', '09:05', 'unused', 'Asia/Shanghai'))
      .toEqual({ kind: 'daily', daily: { time: '09:05:00', time_zone: 'Asia/Shanghai' } })
    expect(patrolTimingOf('hourly', 'unused', 'unused', 'UTC'))
      .toEqual({ kind: 'cron', cron: { expression: '0 * * * *', time_zone: 'UTC' } })
    expect(patrolTimingOf('cron', 'unused', '30 8 * * 1-5', 'UTC'))
      .toEqual({ kind: 'cron', cron: { expression: '30 8 * * 1-5', time_zone: 'UTC' } })
  })
})

describe('personaChanged', () => {
  it('compares trimmed drafts against the stored persona', () => {
    const role = roleOf('r1', 'stored')
    expect(personaChanged(role, ' stored ')).toBe(false)
    expect(personaChanged(role, 'other')).toBe(true)
    expect(personaChanged(role, '  ')).toBe(true)
    expect(personaChanged(undefined, '')).toBe(false)
    expect(personaChanged(undefined, 'x')).toBe(true)
  })
})

describe('runBindSubmit', () => {
  it('creates a role with the persona, binds, and arms patrol in order', async () => {
    const calls: Record<string, unknown>[] = []
    const post = vi.fn(async (_channel: string, body: Record<string, unknown>) => {
      calls.push(body)
      return body.action === 'roleAdd' ? { created: 'telegram-new' } : {}
    })
    const result = await runBindSubmit(post, inputOf({
      sessionId: 's1',
      creatingRole: true,
      persona: '  评审人设  ',
      patrolOn: true,
      patrolPrompt: ' 逐日检查 ',
      patrolPreset: 'daily',
      patrolTime: '08:30',
    }))
    expect(result).toEqual({ roleId: 'telegram-new' })
    expect(calls).toEqual([
      { action: 'roleAdd', persona: '评审人设' },
      { action: 'bindSession', roleId: 'telegram-new', sessionId: 's1' },
      { action: 'patrolCreate', roleId: 'telegram-new', prompt: '逐日检查', timing: { kind: 'daily', daily: { time: '08:30:00', time_zone: 'Asia/Shanghai' } } },
    ])
  })

  it('binds an existing role and only updates a changed persona', async () => {
    const calls: Record<string, unknown>[] = []
    const post = vi.fn(async (_channel: string, body: Record<string, unknown>) => { calls.push(body); return {} })
    await runBindSubmit(post, inputOf({ sessionId: 's1', roleId: 'telegram-default', persona: ' stored persona ' }))
    expect(calls).toEqual([{ action: 'bindSession', roleId: 'telegram-default', sessionId: 's1' }])
    await runBindSubmit(post, inputOf({ sessionId: 's1', roleId: 'telegram-default', persona: 'revised' }))
    expect(calls[1]).toEqual({ action: 'roleUpdate', roleId: 'telegram-default', persona: 'revised' })
    expect(calls[2]).toEqual({ action: 'bindSession', roleId: 'telegram-default', sessionId: 's1' })
  })

  it('skips patrol when off or promptless, and throws when create returns no id', async () => {
    const calls: Record<string, unknown>[] = []
    const post = vi.fn(async (_channel: string, body: Record<string, unknown>) => {
      calls.push(body)
      return body.action === 'roleAdd' ? { created: 'telegram-new' } : {}
    })
    await runBindSubmit(post, inputOf({ sessionId: 's1', creatingRole: true, persona: '', patrolOn: true, patrolPrompt: '   ' }))
    // Patrol is skipped: the switch is on but the prompt is blank.
    expect(calls).toEqual([
      { action: 'roleAdd', persona: '' },
      { action: 'bindSession', roleId: 'telegram-new', sessionId: 's1' },
    ])
    await expect(runBindSubmit(vi.fn(async () => ({})), inputOf({ sessionId: 's1', creatingRole: true })))
      .rejects.toThrow(/no id/)
  })
})

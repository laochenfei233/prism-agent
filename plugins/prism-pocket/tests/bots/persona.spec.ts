/**
 * Persona injection: the session-to-persona lookup, the presentation
 * append, and the waterfall listener's delegate-then-append order.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendPersona, personaListener, personaOf, POCKET_PERSONA_SECTION } from '../../src/bots/persona.ts'
import { BotStore } from '../../src/bots/store.ts'
import { readBotConfig } from '../../src/bots/validate.ts'
import type { PromptPresentation } from '@deepseek-ai/dsh-system-prompt'

const DIRECTORIES: string[] = []

afterEach(() => {
  for (const directory of DIRECTORIES.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** One store with two roles: a persona on the default, none on the second. */
function storeWithRoles(): BotStore {
  const directory = mkdtempSync(join(tmpdir(), 'pocket-persona-'))
  DIRECTORIES.push(directory)
  const store = new BotStore(join(directory, 'bots.json'))
  store.setConfig(readBotConfig('telegram', { botToken: 't' }))
  store.addRole('telegram', {})
  store.bindRole('telegram', 'telegram-default', 's-default', 'c1', 'op1')
  store.updateRole('telegram', 'telegram-default', { persona: '你是严谨的评审。' })
  const second = store.roles('telegram').find(role => role.id !== 'telegram-default')
  if (second === undefined) throw new Error('the second role is missing')
  store.bindRole('telegram', second.id, 's-second', 'c2', 'op2')
  return store
}

describe('personaOf', () => {
  it('resolves the bound role persona and reads empty without a binding', () => {
    const store = storeWithRoles()
    expect(personaOf(store, 's-default')).toBe('你是严谨的评审。')
    expect(personaOf(store, 's-second')).toBe('')
    expect(personaOf(store, 'unknown')).toBe('')
    expect(personaOf(store, undefined)).toBe('')
  })
})

describe('appendPersona', () => {
  it('appends the section with the given order and skips empty text', () => {
    const assembly: PromptPresentation = { sections: [], contexts: [], variables: {} }
    expect(appendPersona(assembly, '', 7)).toBe(assembly)
    expect(assembly.sections).toEqual([])
    expect(appendPersona(assembly, '你是评审。', 7)).toBe(assembly)
    expect(assembly.sections).toEqual([{ name: POCKET_PERSONA_SECTION, order: 7, text: '你是评审。' }])
  })
})

describe('personaListener', () => {
  it('delegates first and appends only when the session binds a persona', async () => {
    const store = storeWithRoles()
    const listener = personaListener(store, 7)
    const next = vi.fn(async () => ({ sections: [{ name: 'BASE', order: 1, text: 'base' }], contexts: [], variables: {} }) satisfies PromptPresentation)
    const withPersona = await listener({ sections: [], contexts: [], variables: {} }, { session: { id: 's-default' } }, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(withPersona.sections).toEqual([
      { name: 'BASE', order: 1, text: 'base' },
      { name: POCKET_PERSONA_SECTION, order: 7, text: '你是严谨的评审。' },
    ])
    const plain = await listener({ sections: [], contexts: [], variables: {} }, { session: { id: 's-second' } }, next)
    expect(plain.sections).toHaveLength(1)
    const sessionless = await listener({ sections: [], contexts: [], variables: {} }, {}, next)
    expect(sessionless.sections).toHaveLength(1)
  })
})

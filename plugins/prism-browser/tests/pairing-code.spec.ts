import { describe, expect, it } from 'vitest'
import { normalizeCode, PairingCodeStore } from '../src/pairing-code.ts'

describe('PairingCodeStore', () => {
  it('issues XXXX-XXXX codes from the unambiguous alphabet', () => {
    const store = new PairingCodeStore({ ttlMs: 60_000, maxUses: 1 })
    const view = store.issue()
    expect(view.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/u)
    expect(view.remainingUses).toBe(1)
    expect(store.active()).toEqual(view)
  })

  it('validates non-consumingly across dash/case variants and rejects garbage', () => {
    const store = new PairingCodeStore({ ttlMs: 60_000, maxUses: 3 })
    const { code } = store.issue()
    expect(store.isValid(code)).toBe(true)
    expect(store.isValid(code.toLowerCase().replace('-', ''))).toBe(true)
    expect(store.isValid(` ${code} `)).toBe(true)
    expect(store.isValid(undefined)).toBe(false)
    expect(store.isValid('')).toBe(false)
    expect(store.isValid('1234-5678')).toBe(false)
    expect(store.isValid(code.slice(0, 7))).toBe(false)
  })

  it('consumes uses, burns out at maxUses, and rejects after expiry', async () => {
    const store = new PairingCodeStore({ ttlMs: 60_000, maxUses: 2 })
    const { code } = store.issue()
    expect(store.consume(code)).toBe(true)
    expect(store.active()?.remainingUses).toBe(1)
    expect(store.consume(`-${code.toLowerCase()}-`)).toBe(true)
    expect(store.active()).toBeUndefined()
    expect(store.consume(code)).toBe(false)

    const expiring = new PairingCodeStore({ ttlMs: 30, maxUses: 3 })
    const view = expiring.issue()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(expiring.isValid(view.code)).toBe(false)
    expect(expiring.consume(view.code)).toBe(false)
    expect(expiring.active()).toBeUndefined()
  })

  it('invalidates the previous code when a new one is issued', () => {
    const store = new PairingCodeStore({ ttlMs: 60_000, maxUses: 3 })
    const first = store.issue()
    const second = store.issue()
    expect(second.code).not.toBe(first.code)
    expect(store.isValid(first.code)).toBe(false)
    expect(store.isValid(second.code)).toBe(true)
  })

  it('normalizes typed codes and rejects short or symbolic input', () => {
    expect(normalizeCode('abcd-1234')).toBe('ABCD1234')
    expect(normalizeCode(' ab12 3456 ')).toBe('AB123456')
    expect(normalizeCode(undefined)).toBeUndefined()
    expect(normalizeCode('ABC')).toBeUndefined()
    expect(normalizeCode('ABCD@1234')).toBeUndefined()
  })
})

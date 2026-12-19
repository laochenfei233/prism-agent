/**
 * Both Pocket dictionaries define the same copy, so neither language shows a
 * raw key or an empty label.
 */
import { describe, expect, it } from 'vitest'
import { en, zh } from '../../src/client/locales.ts'

describe('pocket dictionaries', () => {
  it('define the same keys with non-empty copy in both languages', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const copy of [...Object.values(en), ...Object.values(zh)]) expect(copy.trim().length).toBeGreaterThan(0)
  })

  it('word the QR-login validity the same way in both languages', () => {
    expect(en['login.qr.hint']).toContain('{n}')
    expect(zh['login.qr.hint']).toContain('{n}')
  })
})

/**
 * The local salt: one 32-byte random value per installation.
 *
 * With `persistSalt` the salt lives at `<home>/.prism-privacy-salt` (mode
 * 0600), so placeholders survive restarts and a value echoed tomorrow still
 * restores today's identity. Without it a fresh salt is minted each boot and
 * older placeholders become unrestorable text.
 *
 * @module prism-privacy/salt
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'
import { saltPath } from './engine.ts'

/**
 * Load or mint the salt.
 * @param home - the harness home directory.
 * @param persist - whether the salt is reused across restarts.
 * @returns 32 salt bytes.
 */
export function loadSalt(home: string, persist: boolean): Buffer {
  if (!persist) return randomBytes(32)
  const path = saltPath(home)
  try {
    if (existsSync(path)) {
      const stored = readFileSync(path, 'utf8').trim()
      if (/^[0-9a-f]{64}$/i.test(stored)) return Buffer.from(stored, 'hex')
    }
  } catch {
    // An unreadable salt file falls through to a fresh mint and rewrite.
  }
  const salt = randomBytes(32)
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, salt.toString('hex') + '\n', { mode: 0o600 })
  } catch {
    // A home that refuses writes still gets a working per-boot salt.
    try { rmSync(path, { force: true }) } catch { /* nothing to clean */ }
  }
  return salt
}

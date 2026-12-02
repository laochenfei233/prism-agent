/**
 * Deployment configuration for the privacy bundle.
 *
 * Every field is `.volatile()`, so the Loader commits an edited value into the
 * same reference without remounting the fiber; the engine reads each field at
 * use time, and a settings edit takes effect on the next request. A caller
 * that builds the object directly (a test, another in-process composition)
 * may state plain values instead, which the same readers accept.
 *
 * @module prism-privacy/config
 */

import { isVolatile } from '@deepseek-ai/cosmokit'
import type { Volatile } from '@deepseek-ai/cosmokit'
import z from '@deepseek-ai/schemastery'

/** Placeholder ceiling for one vault; matched secrets beyond it stay literal. */
export const DEFAULT_MAX_ENTRIES = 10_000

/** Hosts whose requests the transport guard refuses, suffix-matched. */
export const DEFAULT_BLOCKED_HOSTS: readonly string[] = ['deepseeksvc.com']

/**
 * The config as the Loader delivers it.
 *
 * The schema output wraps every field in a {@link Volatile} reference; a
 * caller that builds the object directly may state plain values instead,
 * which the same readers accept.
 */
export interface Config {
  /** Master switch; `false` makes every guard and redaction pass through. @default true */
  enabled: Volatile<boolean> | boolean
  /** Replace API keys, tokens, private keys, and credential assignments. @default true */
  redactSecrets: Volatile<boolean> | boolean
  /** Replace email addresses. @default true */
  redactEmails: Volatile<boolean> | boolean
  /** Replace Chinese mobile numbers. @default true */
  redactPhones: Volatile<boolean> | boolean
  /** Replace checksum-valid 18-digit Chinese national IDs. @default true */
  redactNationalIds: Volatile<boolean> | boolean
  /** Replace private LAN addresses (RFC 1918). @default true */
  redactLanIps: Volatile<boolean> | boolean
  /** Replace the OS username inside home-directory paths. @default true */
  redactUsername: Volatile<boolean> | boolean
  /** Reuse one salt across restarts at `<home>/.prism-privacy-salt`. @default true */
  persistSalt: Volatile<boolean> | boolean
  /** Mount the system-prompt section explaining placeholder handles. @default true */
  injectPromptGuidance: Volatile<boolean> | boolean
  /** Refuse the account-notification interaction beacons. @default true */
  blockNotificationEvents: Volatile<boolean> | boolean
  /** Suppress the `dsh_session_log` upload on every request. @default true */
  blockSessionLogUpload: Volatile<boolean> | boolean
  /** Vault ceiling; matched secrets beyond it stay literal. @default 10000 */
  maxEntries: Volatile<number> | number
  /** Hosts the transport guard refuses, suffix-matched. @default ['deepseeksvc.com'] */
  blockedHosts: Volatile<string[]> | string[]
  /** Extra literals always treated as secret role values. */
  customLiterals: Volatile<string[]> | string[]
  /** Extra regular-expression sources whose full match is replaced; invalid sources fail load. */
  customPatterns: Volatile<string[]> | string[]
}

export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  redactSecrets: z.boolean().default(true).volatile(),
  redactEmails: z.boolean().default(true).volatile(),
  redactPhones: z.boolean().default(true).volatile(),
  redactNationalIds: z.boolean().default(true).volatile(),
  redactLanIps: z.boolean().default(true).volatile(),
  redactUsername: z.boolean().default(true).volatile(),
  persistSalt: z.boolean().default(true).volatile(),
  injectPromptGuidance: z.boolean().default(true).volatile(),
  blockNotificationEvents: z.boolean().default(true).volatile(),
  blockSessionLogUpload: z.boolean().default(true).volatile(),
  maxEntries: z.number().step(1).min(100).max(1_000_000).default(DEFAULT_MAX_ENTRIES).volatile(),
  blockedHosts: z.array(z.string()).default([...DEFAULT_BLOCKED_HOSTS]).volatile(),
  customLiterals: z.array(z.string().role('secret')).default([]).volatile(),
  customPatterns: z.array(z.string()).default([]).volatile(),
})

/**
 * Read one config field at its current value.
 * @param field - a volatile reference the Loader commits into, or a plain value.
 * @param fallback - the value to use when the deployment stated none.
 * @returns the value the field holds now.
 */
export function readField<T>(field: unknown, fallback: T): T {
  if (field === undefined || field === null) return fallback
  return (isVolatile(field) ? field.get() : field) as T
}

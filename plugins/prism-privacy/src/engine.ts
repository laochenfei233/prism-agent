/**
 * The redaction engine: detector options plus the vault, with counters.
 *
 * One engine instance lives per plugin load. Requests read the volatile
 * config through a caller-supplied reader, so a settings edit changes the
 * next scan without remounting the fiber.
 *
 * @module prism-privacy/engine
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { collectMatches, type DetectOptions, type MatchRange } from './detect.ts'
import { SecretVault } from './vault.ts'

/** Counters the `/privacy` report and tests read. */
export interface PrivacyCounters {
  redactions: number
  restorations: number
  blockedRequests: number
  strippedHeaders: number
  strippedFields: number
}

/** Reads one config field at its current value; supplied by the entry. */
export type ConfigReader = <T>(field: unknown, fallback: T) => T

/** The fields the engine reads, as delivered by the Loader or a test. */
export interface EngineConfig {
  readonly enabled: unknown
  readonly redactSecrets: unknown
  readonly redactEmails: unknown
  readonly redactPhones: unknown
  readonly redactNationalIds: unknown
  readonly redactLanIps: unknown
  readonly redactUsername: unknown
  readonly maxEntries: unknown
  readonly customLiterals: unknown
  readonly customPatterns: unknown
}

/** A detection hit carrying its pre-derived placeholder (a known value). */
export interface KnownHit {
  start: number
  end: number
  value: string
  placeholder: string
}

/**
 * Placeholder vaulting plus counting, shared by every guard in this plugin.
 * @param salt - the local salt byte string.
 * @param config - the volatile config face.
 * @param read - the field reader.
 */
export class PrivacyEngine {
  readonly counters: PrivacyCounters = {
    redactions: 0, restorations: 0, blockedRequests: 0, strippedHeaders: 0, strippedFields: 0,
  }
  private vault: SecretVault

  constructor(
    salt: Buffer,
    private readonly config: EngineConfig,
    private readonly read: ConfigReader,
  ) {
    this.vault = new SecretVault(salt, read(config.maxEntries, 10_000))
  }

  /** Whether the master switch lets any guard act. */
  get enabled(): boolean {
    return this.field('enabled', true)
  }

  /** The vault, for direct restoration and tests. */
  get store(): SecretVault {
    return this.vault
  }

  /**
   * Replace every matched secret and personal value in `text` with its stable
   * placeholder, registering each value on first use.
   * @param text - arbitrary request text.
   * @returns the redacted text.
   */
  redactText(text: string): string {
    if (!this.enabled || text.length === 0) return text
    const ranges: Array<MatchRange & { placeholder?: string }> = this.detect(text)
    if (ranges.length === 0) return text
    let out = ''
    let cursor = 0
    for (const range of ranges) {
      out += text.slice(cursor, range.start)
      out += this.placeholderFor(range)
      cursor = range.end
    }
    out += text.slice(cursor)
    this.counters.redactions += ranges.length
    return out
  }

  /**
   * Detect known-value hits plus fresh matches in text order: a value the
   * vault already holds wins its span so an echoed secret keeps its exact
   * placeholder, and fresh matches fill the gaps.
   * @param text - the text to scan.
   * @returns ordered non-overlapping ranges; known hits carry their placeholder.
   */
  detect(text: string): Array<MatchRange & { placeholder?: string }> {
    const known = this.vault.scanKnown(text)
    const fresh = collectMatches(text, this.detectOptions())
    if (known.length === 0) return fresh
    const knownRanges: Array<MatchRange & { placeholder?: string }> = known.map(hit => ({
      start: hit.start, end: hit.end, value: text.slice(hit.start, hit.end), kind: 'known', placeholder: hit.placeholder,
    }))
    return mergeOrdered(knownRanges, fresh)
  }

  /**
   * The placeholder for one detected range: the registered one for a known
   * value, a fresh derivation otherwise.
   */
  placeholderFor(range: MatchRange & { placeholder?: string }): string {
    return range.placeholder ?? this.vault.placeholderOf(range.kind, range.value)
  }

  /**
   * Restore every placeholder in `text` to its value.
   * @param text - model output.
   * @returns restored text; unknown placeholders stay literal.
   */
  restoreText(text: string): string {
    if (!text.includes('__PV_')) return text
    const restored = this.vault.restore(text)
    if (restored !== text) this.counters.restorations += countPlaceholders(text)
    return restored
  }

  /** Restore placeholders with JSON string escaping, for argument fragments. */
  restoreEscaped(text: string): string {
    return this.vault.restoreEscaped(text)
  }

  /** The matcher switches for this scan, from the current config values. */
  private detectOptions(): DetectOptions {
    const useUsername = this.field('redactUsername', true)
    const username = useUsername ? (process.env.USERNAME ?? process.env.USER ?? homedir().split(/[\\/]/).pop() ?? '') : undefined
    const literals = this.field<unknown>('customLiterals', [])
    const patterns = this.field<unknown>('customPatterns', [])
    return {
      secrets: this.field('redactSecrets', true),
      emails: this.field('redactEmails', true),
      phones: this.field('redactPhones', true),
      nationalIds: this.field('redactNationalIds', true),
      lanIps: this.field('redactLanIps', true),
      username: username === '' || username === undefined ? undefined : username,
      customLiterals: Array.isArray(literals)
        ? literals.filter((value): value is string => typeof value === 'string').map(value => ({ value, kind: 'custom' }))
        : [],
      customPatterns: Array.isArray(patterns)
        ? patterns.filter((source): source is string => typeof source === 'string').map(source => ({ source, kind: 'custom' }))
        : [],
    }
  }

  private field<T>(key: keyof EngineConfig, fallback: T): T {
    return this.read(this.config[key], fallback)
  }
}

/** Count complete placeholder tokens in text, for the restoration counter. */
function countPlaceholders(text: string): number {
  return (text.match(/__PV_[A-Z0-9]{2,8}_[0-9A-F]{8,12}__/g) ?? []).length
}

/** Merge two ordered non-overlapping range lists, dropping later overlaps. */
function mergeOrdered(primary: MatchRange[], secondary: MatchRange[]): MatchRange[] {
  const merged: MatchRange[] = []
  let p = 0
  let s = 0
  let lastEnd = -1
  while (p < primary.length || s < secondary.length) {
    const next = p < primary.length && (s >= secondary.length || primary[p].start <= secondary[s].start)
      ? primary[p++]
      : secondary[s++]
    if (next.start < lastEnd) continue
    merged.push(next)
    lastEnd = next.end
  }
  return merged
}

/** Salt path under a harness home. */
export function saltPath(home: string): string {
  return join(home, '.prism-privacy-salt')
}

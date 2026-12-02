/**
 * The local-only placeholder vault.
 *
 * A placeholder is `__PV_<KIND>_<8HEX>__`, derived from `HMAC-SHA256(salt,
 * kind + ':' + value)` so the same value always maps to the same token within
 * one salt generation: prompts stay cache-friendly and a value echoed across
 * turns keeps its identity. The salt never leaves the machine, and the
 * reverse map exists only in memory, populated when a scan forwards a value;
 * nothing is written to disk beside the salt itself.
 *
 * @module prism-privacy/vault
 */

import { createHmac } from 'node:crypto'

/** Shortest value the known-value scan re-matches on later turns. */
export const KNOWN_VALUE_MIN_LENGTH = 6

/** Known values re-scanned per text; beyond it the scan relies on placeholders already present. */
export const KNOWN_SCAN_LIMIT = 2_000

/** A placeholder's fixed skeleton: `__PV_` + kind + `_` + 8 hex + `__`. */
const PLACEHOLDER_PATTERN = /__PV_([A-Z0-9]{2,8})_([0-9A-F]{8,12})__/g

/** Longest placeholder this vault can mint, bounding the streaming hold-back. */
export const MAX_PLACEHOLDER_LENGTH = '__PV_USERNAME_FFFFFFFFFFFFFFFF____'.length

/** One reverse-map entry: what a placeholder restores to. */
interface Entry {
  kind: string
  value: string
}

/**
 * Bidirectional placeholder store for one salt generation.
 *
 * The size ceiling bounds memory: a scan that forwards past `maxEntries`
 * distinct values evicts the first-registered one, and an evicted value's
 * later occurrence is minted a fresh placeholder (and stays literal on
 * restore) rather than growing the map without bound.
 */
export class SecretVault {
  private readonly forward = new Map<string, string>()
  private readonly reverse = new Map<string, Entry>()
  private readonly knownOrder: string[] = []
  private readonly knownKinds = new Map<string, string>()

  constructor(private readonly salt: Buffer, private readonly maxEntries: number) {}

  /** Distinct values currently held. */
  get size(): number {
    return this.reverse.size
  }

  /**
   * The placeholder for one value, minting and registering it on first use.
   * @param kind - detector category naming the placeholder's KIND segment.
   * @param value - the exact plaintext the placeholder restores to.
   * @returns the stable placeholder for this salt generation.
   */
  placeholderOf(kind: string, value: string): string {
    const existing = this.forward.get(`${kind}:${value}`)
    if (existing !== undefined) return existing
    let placeholder = this.derive(kind, value, 8)
    // A hex collision with a different value lengthens the digest until free;
    // at 2^32 per kind this loop has never been observed to turn.
    while (this.reverse.has(placeholder) && this.reverse.get(placeholder)!.value !== value) {
      placeholder = this.derive(kind, value, 12)
    }
    this.remember(kind, value, placeholder)
    return placeholder
  }

  /** Whether a placeholder is currently restorable. */
  knows(placeholder: string): boolean {
    return this.reverse.has(placeholder)
  }

  /**
   * Restore every known placeholder in `text` to its value.
   * @param text - model output possibly echoing placeholders.
   * @returns the text with each known placeholder replaced by its value.
   */
  restore(text: string): string {
    if (!text.includes('__PV_')) return text
    return text.replace(PLACEHOLDER_PATTERN, (match) => {
      const entry = this.reverse.get(match)
      return entry === undefined ? match : entry.value
    })
  }

  /**
   * Restore placeholders as JSON string bodies: the value is escaped the way
   * `JSON.stringify` would escape it inside a string literal, for fragment
   * contexts where parsing is not an option.
   */
  restoreEscaped(text: string): string {
    if (!text.includes('__PV_')) return text
    return text.replace(PLACEHOLDER_PATTERN, (match) => {
      const entry = this.reverse.get(match)
      return entry === undefined ? match : JSON.stringify(entry.value).slice(1, -1)
    })
  }

  /**
   * Span-end offsets and placeholders of previously vaulted values occurring
   * in `text`, so a secret echoed without its original key context keeps its
   * placeholder. The scan is bounded: values below {@link KNOWN_VALUE_MIN_LENGTH}
   * never re-match, and the whole pass is skipped once the vault outgrows
   * {@link KNOWN_SCAN_LIMIT} (shortcut: large vaults fall back to placeholder
   * matching only; revisit if real deployments reach thousands of values).
   * @param text - outbound text to re-scan.
   * @returns ordered non-overlapping `{ start, end, placeholder }` hits.
   */
  scanKnown(text: string): Array<{ start: number; end: number; placeholder: string }> {
    if (this.knownOrder.length === 0 || this.knownOrder.length > KNOWN_SCAN_LIMIT) return []
    const hits: Array<{ start: number; end: number; placeholder: string }> = []
    for (const value of this.knownOrder) {
      if (value.length < KNOWN_VALUE_MIN_LENGTH) continue
      let from = 0
      for (;;) {
        const start = text.indexOf(value, from)
        if (start === -1) break
        const end = start + value.length
        from = end
        if (hits.some(hit => start < hit.end && end > hit.start)) continue
        hits.push({ start, end, placeholder: this.placeholderOf(this.knownKinds.get(value) ?? 'CRED', value) })
      }
    }
    hits.sort((a, b) => a.start - b.start)
    return hits
  }

  private derive(kind: string, value: string, hexLength: number): string {
    const digest = createHmac('sha256', this.salt).update(`${kind}:${value}`).digest('hex')
    return `__PV_${kind}_${digest.slice(0, hexLength).toUpperCase()}__`
  }

  private remember(kind: string, value: string, placeholder: string): void {
    const entry = { kind, value }
    this.reverse.set(placeholder, entry)
    this.forward.set(`${kind}:${value}`, placeholder)
    if (value.length >= KNOWN_VALUE_MIN_LENGTH && !this.knownKinds.has(value)) {
      this.knownKinds.set(value, kind)
      this.knownOrder.push(value)
      if (this.knownOrder.length > KNOWN_SCAN_LIMIT) this.knownOrder.shift()
    }
    while (this.reverse.size > this.maxEntries) {
      const oldest = this.reverse.keys().next().value
      if (oldest === undefined) break
      const evicted = this.reverse.get(oldest)!
      this.reverse.delete(oldest)
      this.forward.delete(`${evicted.kind}:${evicted.value}`)
    }
  }
}

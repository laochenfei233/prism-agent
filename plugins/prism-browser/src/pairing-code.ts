/**
 * In-memory one-time pairing codes for the extension quick-connect flow.
 * Codes are short-lived and never persisted: a host restart invalidates them,
 * and the durable secret remains the 256-bit pairing token.
 * @module @prism/prism-browser/pairing-code
 */

import { randomBytes } from 'node:crypto'

interface ActiveCode {
  readonly code: string
  readonly expiresAt: number
  readonly maxUses: number
  uses: number
}

/** Unambiguous 32-char alphabet (no 0/O/1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export interface PairingCodeView {
  readonly code: string
  readonly expiresAt: number
  readonly remainingUses: number
}

/** Generation and validation policy for one store. */
export interface PairingCodeOptions {
  /** Milliseconds a code stays valid. */
  readonly ttlMs: number
  /** Times a code may complete a pairing before it burns out. */
  readonly maxUses: number
}

/**
 * Holds one active pairing code at a time; issuing a new code invalidates the
 * previous one so the Settings card always shows the only code worth typing.
 */
export class PairingCodeStore {
  private current: ActiveCode | undefined

  constructor(private readonly options: PairingCodeOptions) {}

  /**
   * Issue (or re-issue) the active pairing code in `XXXX-XXXX` shape.
   * @returns the code view for display.
   */
  issue(): PairingCodeView {
    const draw = (length: number): string => {
      const bytes = randomBytes(length)
      let out = ''
      for (let index = 0; index < length; index += 1) {
        out += CODE_ALPHABET[bytes[index]! % CODE_ALPHABET.length]
      }
      return out
    }
    const code = `${draw(4)}-${draw(4)}`
    this.current = {
      code,
      expiresAt: Date.now() + this.options.ttlMs,
      maxUses: this.options.maxUses,
      uses: 0,
    }
    return this.view()
  }

  /** The active code view, or undefined once expired or burned out. */
  active(): PairingCodeView | undefined {
    const current = this.current
    if (current === undefined) return undefined
    if (current.expiresAt <= Date.now() || current.uses >= current.maxUses) return undefined
    return this.view()
  }

  /**
   * Non-consuming validity check used by the upgrade fence.
   * @param candidate - code typed into the extension.
   * @returns whether the normalized code is the active, unexpired, unburned code.
   */
  isValid(candidate: string | undefined | null): boolean {
    const normalized = normalizeCode(candidate)
    const stored = normalizeCode(this.current?.code)
    if (this.current === undefined || normalized === undefined || stored === undefined) return false
    return normalized === stored
      && this.current.expiresAt > Date.now()
      && this.current.uses < this.current.maxUses
  }

  /**
   * Consume one use after a socket actually completed pairing.
   * @param candidate - normalized-or-raw code from the paired socket.
   * @returns whether a use was consumed.
   */
  consume(candidate: string | undefined | null): boolean {
    if (!this.isValid(candidate)) return false
    const current = this.current!
    current.uses += 1
    return true
  }

  private view(): PairingCodeView {
    const current = this.current!
    return {
      code: current.code,
      expiresAt: current.expiresAt,
      remainingUses: Math.max(0, current.maxUses - current.uses),
    }
  }
}

/** Normalize a typed pairing code: trim, drop separators, uppercase. */
export function normalizeCode(candidate: string | undefined | null): string | undefined {
  if (typeof candidate !== 'string') return undefined
  const normalized = candidate.trim().replaceAll(/[\s-]/gu, '').toUpperCase()
  return /^[A-Z0-9]{8}$/u.test(normalized) ? normalized : undefined
}

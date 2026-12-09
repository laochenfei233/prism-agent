/**
 * In-memory discovery window for zero-input extension pairing. When the owner
 * opens the Settings section (or clicks 重新开启), the host serves pairing
 * offers to loopback callers for a bounded window; the extension popup probes
 * candidate ports and claims the offer, so the user never types anything.
 * Offers are never persisted: a host restart closes every window.
 * @module @prism/prism-browser/discovery
 */

/** Milliseconds a discovery window stays open. */
export const DISCOVERY_WINDOW_TTL_MS = 10 * 60_000

export interface DiscoveryWindowView {
  /** Epoch ms when the window closes. */
  readonly expiresAt: number
}

/** One window per host process; opening again refreshes the deadline. */
export class DiscoveryWindowStore {
  private expiresAt = 0

  constructor(private readonly ttlMs: number = DISCOVERY_WINDOW_TTL_MS) {}

  /** Open (or refresh) the discovery window. */
  open(): DiscoveryWindowView {
    this.expiresAt = Date.now() + this.ttlMs
    return { expiresAt: this.expiresAt }
  }

  /** Close the window immediately (e.g. token rotation revokes pairing offers). */
  close(): void {
    this.expiresAt = 0
  }

  /** Whether the window is currently open. */
  isOpen(now: number = Date.now()): boolean {
    return this.expiresAt > now
  }

  /** The current window view, or undefined when closed/expired. */
  view(now: number = Date.now()): DiscoveryWindowView | undefined {
    return this.isOpen(now) ? { expiresAt: this.expiresAt } : undefined
  }
}

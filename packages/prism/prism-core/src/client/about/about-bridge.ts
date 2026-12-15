/**
 * The shell-injected update carrier, read and derived for the About section.
 *
 * The desktop shell defines `globalThis.dshDesktop` with `protocolVersion: 1`
 * and an optional `updates` bridge (bundle-time injection; see
 * apps/desktop/scripts/bundle-runtime.mjs). Anywhere else — a plain browser,
 * the unpackaged `dsh web` page, or a stale runtime — the carrier is absent
 * and the section degrades to a static line. The update source is fixed to
 * the domestic mirror with this repository's GitHub Releases as the fallback;
 * the client never selects artifacts or authorizes installation, it only
 * renders shell-owned state.
 */

/** Update lifecycle phase, mirroring the shell's presentation wire. */
export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'ready'
  | 'error'

/** Classified failure family, mirroring the shell's presentation wire. */
export type UpdateFailureKind =
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'install'
  | 'install-network'
  | 'stop-failed'

/** One update-state snapshot; a superset of the shell's presentation wire. */
export interface AboutUpdateState {
  readonly phase: UpdatePhase
  readonly version?: string
  readonly percent?: number
  readonly failure?: UpdateFailureKind
  readonly currentVersion?: string
  /** Unix epoch milliseconds of the last completed check. */
  readonly lastCheck?: number
  readonly lastError?: string
  readonly source?: {
    /** Whether the active list is a user-configured override. */
    readonly custom?: boolean
    /** Display host for the source line; set when a named source is configured. */
    readonly host?: string
    readonly repo?: string
    readonly releaseUrl?: string
  }
}

/** The About section's source panel wire: active endpoints and the defaults. */
export interface AboutUpdateSources {
  readonly endpoints: readonly string[]
  readonly defaultEndpoints: readonly string[]
}

/**
 * The carrier API. `status`/`open`/`subscribe` are the shared presentation
 * contract; `check` is this shell's additive manual-check extension, and
 * `sources`/`setSources` the additive source-panel extension — both probed
 * for feature detection so an older shell still degrades to `open`.
 */
export interface DesktopUpdateCarrier {
  status(): Promise<AboutUpdateState>
  open(): Promise<void>
  subscribe(listener: (state: AboutUpdateState) => void): () => void
  check?(): Promise<AboutUpdateState>
  sources?(): Promise<AboutUpdateSources>
  setSources?(endpoints: readonly string[]): Promise<AboutUpdateSources>
}

/**
 * Reads the shell-injected carrier; null outside the desktop shell.
 * @returns the protocol-1 update carrier, or null when the shell does not expose one.
 */
export function readCarrier(): DesktopUpdateCarrier | null {
  const global = globalThis as {
    dshDesktop?: { protocolVersion?: number; updates?: Partial<DesktopUpdateCarrier> }
  }
  const carrier = global.dshDesktop
  const updates = carrier?.updates
  if (carrier?.protocolVersion !== 1) return null
  if (
    typeof updates?.status !== 'function'
    || typeof updates.open !== 'function'
    || typeof updates.subscribe !== 'function'
  ) {
    return null
  }
  return updates as DesktopUpdateCarrier
}

/** Which action the primary button offers. */
export type ButtonState = 'idle' | 'checking' | 'upToDate' | 'available' | 'error' | 'progress'

/**
 * Derives the primary button from the phase; `checked` marks that a manual
 * check has completed, which turns a quiet idle into the explicit up-to-date
 * state. `progress` means the phase owns the button's place (the progress
 * area renders instead) — a successful install ends with the shell exiting,
 * so there is no action to offer during download and install.
 * @param phase - the current update phase.
 * @param checked - whether a manual check has completed.
 * @returns the primary button state for the phase.
 */
export function deriveButtonState(phase: UpdatePhase, checked: boolean): ButtonState {
  if (phase === 'checking') return 'checking'
  if (phase === 'downloading' || phase === 'verifying' || phase === 'installing' || phase === 'ready') {
    return 'progress'
  }
  if (phase === 'available') return 'available'
  if (phase === 'error') return 'error'
  return checked ? 'upToDate' : 'idle'
}

/** The source card's badge key and address line, derived from the snapshot. */
export interface SourceView {
  /** Badge copy key: the custom, mirror, or GitHub state. */
  badgeKey: 'sourceGitHub' | 'sourceMirror' | 'sourceCustom'
  /** Address-line text: the mirror host, the custom host, the GitHub repository, or empty. */
  label: string
  /** Address-line href: the Releases page for a repository; empty when the line is display-only or unavailable. */
  href: string
}

/**
 * Derives the source card's badge and address line. A custom selection
 * displays its first endpoint's host as user-configured; a built-in mirror
 * displays its named host — display and actual are intentionally separated,
 * so the host is not a navigable page and gets no href. A bare GitHub
 * configuration keeps the repository link; anything else is the unavailable
 * state. The changelog and feedback links stay on GitHub and are rendered
 * straight from the snapshot's repository facts.
 * @param source - Source facts from the shell snapshot, when present.
 * @returns The badge key and the address line's text and href.
 */
export function deriveSourceView(source: AboutUpdateState['source'] | undefined): SourceView {
  const custom = source?.custom === true
  const host = source?.host ?? ''
  if (custom && host !== '') return { badgeKey: 'sourceCustom', href: '', label: host }
  if (!custom && host !== '') return { badgeKey: 'sourceMirror', href: '', label: host }
  const repo = source?.repo ?? ''
  if (repo !== '') return { badgeKey: 'sourceGitHub', href: source?.releaseUrl ?? '', label: repo }
  return { badgeKey: 'sourceGitHub', href: '', label: '' }
}

/**
 * Whether one endpoint string is an absolute http(s) URL with a host.
 * @param value - the endpoint string to validate.
 * @returns true when the value is an absolute http(s) URL with a nonempty host.
 */
export function isValidEndpoint(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && url.hostname !== ''
  } catch {
    return false
  }
}

/** Which built-in family an endpoint belongs to; anything else is custom. */
export type EndpointKind = 'mirror' | 'github' | 'custom'

/** The built-in mirror CDN that ships with the app (request path prefix). */
const MIRROR_HOST = 'cdn.xyern.com'
const MIRROR_PATH = '/prism-agent/'

/**
 * Classifies one endpoint for the source selector.
 * @param value - the endpoint URL.
 * @returns mirror for the built-in CDN, github for a GitHub releases endpoint, custom otherwise.
 */
export function classifyEndpoint(value: string): EndpointKind {
  if (!isValidEndpoint(value)) return 'custom'
  const url = new URL(value)
  if (url.host === MIRROR_HOST && url.pathname.startsWith(MIRROR_PATH)) return 'mirror'
  if (url.host === 'github.com' && url.pathname.includes('/releases/')) return 'github'
  return 'custom'
}

/** The source selector's mode, derived from the first endpoint in the list. */
export type SourceMode = 'mirror' | 'github' | 'custom'

/**
 * Derives the selector's mode from the active endpoint list.
 * @param endpoints - the active ordered list.
 * @returns mirror when the mirror is checked first, github when GitHub is first, custom otherwise.
 */
export function deriveSourceMode(endpoints: readonly string[]): SourceMode {
  const first = endpoints[0]
  if (first === undefined) return 'mirror'
  return classifyEndpoint(first) === 'custom' ? 'custom' : classifyEndpoint(first)
}

/**
 * The endpoint list a selector mode stands for. Every mode keeps the GitHub
 * Releases fallback behind the primary, mirroring the compiled default.
 * @param mode - the selected mode.
 * @param defaults - the compiled default endpoints (mirror first, GitHub fallback).
 * @param customEndpoints - the user's custom mirror URLs, checked in order.
 * @returns the ordered endpoint list to persist.
 */
export function endpointsForMode(
  mode: SourceMode,
  defaults: readonly string[],
  customEndpoints: readonly string[],
): string[] {
  const github = defaults.find(endpoint => classifyEndpoint(endpoint) === 'github')
    ?? 'https://github.com/laochenfei233/prism-agent/releases/latest/download/latest.json'
  if (mode === 'mirror') return [...defaults]
  if (mode === 'github') return [github]
  return [...customEndpoints.filter(endpoint => classifyEndpoint(endpoint) === 'custom'), github]
}

/**
 * The custom endpoints of an active list, in their check order.
 * @param endpoints - the active endpoint list.
 * @returns the custom endpoint URLs in order.
 */
export function customEndpointsOf(endpoints: readonly string[]): string[] {
  return endpoints.filter(endpoint => classifyEndpoint(endpoint) === 'custom')
}

/**
 * Reorders the source list so one endpoint is checked first. The endpoint
 * moves to the front; a missing endpoint is prepended.
 * @param endpoints - the current ordered list.
 * @param primary - the endpoint to check first.
 * @returns the reordered list.
 */
export function withPrimary(endpoints: readonly string[], primary: string): string[] {
  return [primary, ...endpoints.filter(endpoint => endpoint !== primary)]
}

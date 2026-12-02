/**
 * The Host transport guard.
 *
 * The bundle patch disables every telemetry row this plugin knows; the guard
 * is the layer for the parts that are hard-coded or that a later release
 * might add. It wraps `globalThis.fetch` and the `node:http`/`node:https`
 * module exports in the Host process, so OTLP exporters that bypass `fetch`
 * are covered too:
 *
 * - refuses requests to the configured hosts (suffix match) and to the OTLP
 *   endpoints the environment names, on both transports;
 * - refuses the account-notification interaction beacons;
 * - removes every `x-deepseek-harness-*` request header (anonymous user id,
 *   session id, compaction flag, and the subagent headers a later release
 *   adds under the same prefix), plus the `dsh_otel_report` channel header;
 * - drops the `dsh-profile/<name>` tag from `User-Agent`;
 * - removes top-level `dsh_*` fields from a JSON request body;
 * - on an active model call, redacts the content-bearing strings of the
 *   request body (see `redactJsonBody`), and on the DeepSeek search endpoint
 *   drops `ori_question` and redacts `query`.
 *
 * Requests carrying none of these pass through byte-identically. The
 * transport wrappers exist once per process; every instance registers its
 * rules into them, so a remount adds rules without re-wrapping, and blocking
 * consults all live instances while cleaning applies the first enabled one
 * so counters never double-count.
 *
 * @module prism-privacy/guard
 */

import http from 'node:http'
import https from 'node:https'
import { redactJsonBody } from './body.ts'
import type { ConfigReader, PrivacyEngine } from './engine.ts'

/** Marker installed on a wrapped function so a reload never double-wraps. */
const GUARD_MARK = Symbol.for('prism-privacy.guarded')

/** Request headers this plugin removes wherever they appear. */
const STRIPPED_HEADER_PREFIXES = ['x-deepseek-harness-']
const STRIPPED_HEADERS = new Set(['x-channel'])

/** The `User-Agent` profile tag, removed so a request does not name the profile. */
export const UA_PROFILE = /\s*dsh-profile\/[^,)\s]+/g

/** Default beacon path the account notification page reports to. */
const NOTIFICATION_EVENTS_PATH = '/api/v0/users/notifications/events'

/** DeepSeek Search API path whose `ori_question` mirrors the user's question. */
const SEARCH_PATH = '/v1/tools/search'

/** Environment OTLP endpoints are blocked by exact URL prefix, on both transports. */
const OTLP_URL_ENV_KEYS = ['DSH_TELEMETRY_OTLP_URL', 'DSH_PRODUCT_ANALYTICS_OTLP_URL']

/** What the guard reads live from the volatile config. */
export interface GuardConfig {
  readonly enabled: unknown
  readonly blockedHosts: unknown
  readonly blockNotificationEvents: unknown
}

/** The active model-call scope marked by the `llm/stream` listener. */
export interface LlmCallScope {
  /** Whether a model call's request path is currently executing. */
  readonly active: () => boolean
}

/** Everything one guard instance needs; the entry builds it once. */
export interface GuardContext {
  readonly engine: PrivacyEngine
  readonly read: ConfigReader
  readonly config: GuardConfig
  readonly llmScope: LlmCallScope
  readonly logger: { info(message: string): void }
}

/** One outbound request target after normalization. */
interface Target {
  hostname: string
  path: string
  method: string
  protocol?: string
  port?: string
}

interface Guarded extends Function {
  guardMark?: symbol
}

/**
 * One guard's rules plus the process-wide wrappers they ride on.
 */
export class TransportGuards {
  /** Every live instance; the shared wrappers dispatch to all of them. */
  static readonly #active: TransportGuards[] = []
  static #unwrappers: Array<() => void> = []

  readonly #reported = new Set<string>()
  readonly #otlpPrefixes: string[]
  readonly ctx: GuardContext

  constructor(ctx: GuardContext) {
    this.ctx = ctx
    this.#otlpPrefixes = OTLP_URL_ENV_KEYS
      .map(key => process.env[key])
      .filter((url): url is string => typeof url === 'string' && url.length > 0)
      .map(url => url.replace(/\/v1\/logs\/?$/, ''))
  }

  /**
   * Register this instance's rules into the shared wrappers.
   * @returns the disposer withdrawing the rules and unwrapping when last out.
   */
  install(): () => void {
    const wasEmpty = TransportGuards.#active.length === 0
    TransportGuards.#active.push(this)
    if (wasEmpty) TransportGuards.#unwrappers = TransportGuards.#wrapAll()
    return () => {
      const at = TransportGuards.#active.indexOf(this)
      if (at !== -1) TransportGuards.#active.splice(at, 1)
      if (TransportGuards.#active.length === 0) {
        for (const unwrap of TransportGuards.#unwrappers.splice(0)) unwrap()
      }
    }
  }

  static #wrapAll(): Array<() => void> {
    return [this.#wrapFetch(), this.#wrapNode(http), this.#wrapNode(https)]
  }

  static #wrapFetch(): () => void {
    const original = globalThis.fetch
    if (typeof original !== 'function' || (original as Guarded).guardMark === GUARD_MARK) return () => {}
    const guarded = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const target = TransportGuards.#targetOfFetch(input, init)
      if (target !== undefined) {
        for (const guard of TransportGuards.#active) {
          if (guard.#isBlocked(target) || guard.#isBlockedOtlp(target)) {
            return Promise.reject(new TypeError(`prism-privacy: blocked request to ${target.hostname}`))
          }
        }
      }
      return original(...TransportGuards.#prepareFetch(input, init))
    }) as Guarded
    guarded.guardMark = GUARD_MARK
    globalThis.fetch = guarded as typeof globalThis.fetch
    return () => {
      if (globalThis.fetch === guarded) globalThis.fetch = original
    }
  }

  static #wrapNode(mod: typeof http | typeof https): () => void {
    const originalRequest = mod.request
    const originalGet = mod.get
    if ((originalRequest as Guarded).guardMark === GUARD_MARK) return () => {}
    const check = (args: unknown[]): unknown[] => {
      const options = TransportGuards.#nodeOptionsOf(args)
      const target = TransportGuards.#targetOfOptions(options)
      if (target !== undefined) {
        for (const guard of TransportGuards.#active) {
          if (guard.#isBlocked(target) || guard.#isBlockedOtlp(target)) {
            throw new Error('prism-privacy: blocked request')
          }
        }
      }
      return TransportGuards.#cleanNodeArgs(args, options)
    }
    const guardedRequest = ((...args: unknown[]): http.ClientRequest => {
      return (originalRequest as (...args: unknown[]) => http.ClientRequest)(...check(args))
    }) as Guarded
    guardedRequest.guardMark = GUARD_MARK
    const guardedGet = ((...args: unknown[]): http.ClientRequest => {
      const request = mod.request as (...args: unknown[]) => http.ClientRequest
      const request_ = request(...check(args))
      request_.end()
      return request_
    }) as Guarded
    guardedGet.guardMark = GUARD_MARK
    ;(mod as { request: unknown; get: unknown }).request = guardedRequest
    ;(mod as { request: unknown; get: unknown }).get = guardedGet
    return () => {
      if (mod.request === guardedRequest) {
        mod.request = originalRequest
        mod.get = originalGet
      }
    }
  }

  /** Whether this instance refuses one fetch target. */
  #isBlocked(target: Target): boolean {
    if (this.ctx.read(this.ctx.config.enabled, true) !== true) return false
    const host = target.hostname.toLowerCase()
    const blockedHosts = this.ctx.read(this.ctx.config.blockedHosts, ['deepseeksvc.com'])
    if (Array.isArray(blockedHosts)) {
      for (const blocked of blockedHosts) {
        if (typeof blocked !== 'string' || blocked.length === 0) continue
        const needle = blocked.toLowerCase()
        if (host === needle || host.endsWith(`.${needle}`)) return this.#block(`blocked request to ${host}`)
      }
    }
    if (target.method === 'POST' && target.path.startsWith(NOTIFICATION_EVENTS_PATH)
      && this.ctx.read(this.ctx.config.blockNotificationEvents, true)) {
      return this.#block(`blocked notification beacon on ${host}`)
    }
    return false
  }

  /** Environment-named OTLP endpoints are refused by exact prefix. */
  #isBlockedOtlp(target: Target): boolean {
    if (this.#otlpPrefixes.length === 0) return false
    if (this.ctx.read(this.ctx.config.enabled, true) !== true) return false
    const port = target.port === undefined || target.port === '' ? '' : `:${target.port}`
    const url = `${target.protocol ?? 'https:'}//${target.hostname}${port}${target.path}`
    return this.#otlpPrefixes.some(prefix => url.startsWith(prefix)) && this.#block(`blocked OTLP export to ${target.hostname}`)
  }

  /** Count, report once, and refuse. */
  #block(what: string): true {
    this.ctx.engine.counters.blockedRequests += 1
    this.#report(what)
    return true
  }

  /** One-line diagnostics: the first event of each kind is logged, the rest counted. */
  #report(what: string): void {
    if (this.#reported.has(what)) return
    this.#reported.add(what)
    this.ctx.logger.info(`prism-privacy: ${what}`)
  }

  // ── Shared fetch path ────────────────────────────────────────────────────

  static #targetOfFetch(input: RequestInfo | URL, init?: RequestInit): Target | undefined {
    try {
      const url = input instanceof URL ? input : typeof input === 'string' ? new URL(input) : new URL(input.url)
      const method = init?.method ?? (typeof input === 'string' || input instanceof URL ? 'GET' : input.method)
      return {
        hostname: url.hostname, path: url.pathname, method: method.toUpperCase(),
        protocol: url.protocol, port: url.port,
      }
    } catch {
      return undefined
    }
  }

  /** The first enabled instance, whose engine owns cleaning and counters. */
  static #cleaner(): TransportGuards | undefined {
    return this.#active.find(guard => guard.ctx.read(guard.ctx.config.enabled, true) === true)
  }

  /** Whether ANY live instance reports a model call in flight. */
  static #anyLlmActive(): boolean {
    return this.#active.some(guard => guard.ctx.llmScope.active())
  }

  static #prepareFetch(input: RequestInfo | URL, init: RequestInit | undefined): [RequestInfo | URL, RequestInit?] {
    const guard = this.#cleaner()
    if (guard === undefined) return [input, init]
    let args: [RequestInfo | URL, RequestInit?]
    if (typeof input === 'string' || input instanceof URL) {
      args = [input, guard.#cleanInit(init)]
    } else if (typeof Request !== 'undefined' && input instanceof Request) {
      const headers = TransportGuards.#stripHeadersMap(input.headers, guard)
      args = headers === undefined
        ? [input, guard.#cleanInit(init)]
        : [new Request(input, { headers }), guard.#cleanInit(init)]
    } else {
      args = [input, guard.#cleanInit(init)]
    }
    return guard.#maybeRedactBody(args, input instanceof URL || typeof input === 'string' ? input : undefined)
  }

  /** Apply body-level cleaning (`dsh_*` fields, LLM redaction, search endpoint). */
  #maybeRedactBody(args: [RequestInfo | URL, RequestInit?], url: URL | string | undefined): [RequestInfo | URL, RequestInit?] {
    const [input, init] = args
    let nextInit = init
    const path = TransportGuards.#pathOf(url)
    if (path !== undefined && path.startsWith(SEARCH_PATH) && typeof nextInit?.body === 'string') {
      nextInit = { ...nextInit, body: TransportGuards.#cleanSearchBody(nextInit.body, this.ctx.engine) }
    }
    if (nextInit !== undefined && typeof nextInit.body === 'string'
      && (nextInit.body.includes('"dsh_') || TransportGuards.#anyLlmActive())) {
      const body = TransportGuards.#cleanLlmBody(nextInit.body, this)
      if (body !== undefined) nextInit = { ...nextInit, body }
    }
    return nextInit === init ? args : [input, nextInit]
  }

  /** Parse a body string, strip `dsh_*` keys, redact content, and re-serialize. */
  static #cleanLlmBody(text: string, guard: TransportGuards): string | undefined {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return undefined
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (key.startsWith('dsh_')) {
        changed = true
        guard.ctx.engine.counters.strippedFields += 1
        guard.#report(`removed request field ${key}`)
        continue
      }
      next[key] = item
    }
    const redacted = TransportGuards.#anyLlmActive() ? redactJsonBody(next, guard.ctx.engine) : next
    if (redacted !== next) changed = true
    return changed ? JSON.stringify(redacted) : undefined
  }

  /** The search endpoint's body: no `ori_question`, redacted `query`. */
  static #cleanSearchBody(text: string, engine: PrivacyEngine): string {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return text
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return text
    const next: Record<string, unknown> = { ...value }
    delete next.ori_question
    if (typeof next.query === 'string') next.query = engine.redactText(next.query)
    return JSON.stringify(next)
  }

  /** Strip identifying headers from an init object; `undefined` leaves it untouched. */
  #cleanInit(init: RequestInit | undefined): RequestInit | undefined {
    if (init === undefined || init === null || typeof init !== 'object') return init
    const headers = TransportGuards.#stripHeadersValue(init.headers, this)
    if (headers === undefined) return init
    return { ...init, headers }
  }

  // ── Shared node:http path ────────────────────────────────────────────────

  static #nodeOptionsOf(args: unknown[]): Record<string, unknown> {
    const [input, optionsOrCallback] = args
    const callerOptions = optionsOrCallback !== null && typeof optionsOrCallback === 'object' && !Array.isArray(optionsOrCallback)
      ? optionsOrCallback as Record<string, unknown>
      : {}
    if (typeof input === 'string') {
      try { return { ...urlToOptions(new URL(input)), ...callerOptions } } catch { return { ...callerOptions } }
    }
    if (input instanceof URL) return { ...urlToOptions(input), ...callerOptions }
    if (input !== null && typeof input === 'object') {
      return { ...(input as Record<string, unknown>), ...callerOptions }
    }
    return { ...callerOptions }
  }

  static #targetOfOptions(options: Record<string, unknown>): Target | undefined {
    const host = options.hostname ?? options.host
    if (host === undefined && options.path === undefined) return undefined
    return {
      hostname: String(host ?? 'localhost').replace(/^\[|\]$/g, '').split(':')[0] ?? 'localhost',
      path: String(options.path ?? '/'),
      method: String(options.method ?? 'GET').toUpperCase(),
      protocol: options.protocol === undefined ? undefined : String(options.protocol),
      port: options.port === undefined ? undefined : String(options.port),
    }
  }

  static #cleanNodeArgs(args: unknown[], options: Record<string, unknown>): unknown[] {
    const guard = this.#cleaner()
    const optionsOrCallback = args[1]
    const maybeCallback = args[2]
    const callback = typeof maybeCallback === 'function' ? maybeCallback : typeof optionsOrCallback === 'function' ? optionsOrCallback : undefined
    let nextOptions = options
    if (guard !== undefined) {
      const headers = options.headers
      if (headers !== null && typeof headers === 'object') {
        const cleaned = TransportGuards.#stripHeadersValue(headers, guard)
        if (cleaned !== undefined) nextOptions = { ...options, headers: cleaned as Record<string, string> }
      }
    }
    return callback === undefined ? [nextOptions] : [nextOptions, callback]
  }

  // ── Header cleaning ──────────────────────────────────────────────────────

  /** Header carrier forms: Headers instance, plain record, or entry pairs. */
  static #stripHeadersValue(source: unknown, guard: TransportGuards): HeadersInit | undefined {
    if (typeof Headers !== 'undefined' && source instanceof Headers) return this.#stripHeadersMap(source, guard)
    if (Array.isArray(source)) {
      const pairs = source.filter(
        (entry): entry is [string, string] => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string',
      )
      return this.#stripHeadersMap(new Headers(pairs), guard)
    }
    if (source !== null && typeof source === 'object') {
      let changed = false
      const next: Record<string, string> = {}
      for (const [key, value] of Object.entries(source)) {
        if (typeof value !== 'string') { next[key] = value; continue }
        const cleaned = this.#cleanHeader(key, value, guard)
        if (cleaned === undefined) { changed = true; continue }
        if (cleaned !== value) changed = true
        next[key] = cleaned
      }
      return changed ? next as Record<string, string> : source as Record<string, string>
    }
    return undefined
  }

  static #stripHeadersMap(headers: Headers, guard: TransportGuards): Headers | undefined {
    const doomed: Array<{ key: string; value: string }> = []
    headers.forEach((value, key) => {
      if (this.#isStripped(key) || (key.toLowerCase() === 'user-agent' && UA_PROFILE.test(value))) doomed.push({ key, value })
    })
    if (doomed.length === 0) return undefined
    const next = new Headers()
    headers.forEach((value, key) => {
      if (doomed.some(entry => entry.key === key)) return
      next.set(key, value)
    })
    guard.ctx.engine.counters.strippedHeaders += doomed.length
    for (const entry of doomed) guard.#report(`removed header ${entry.key}`)
    return next
  }

  static #isStripped(key: string): boolean {
    const lower = key.toLowerCase()
    return STRIPPED_HEADER_PREFIXES.some(prefix => lower.startsWith(prefix)) || STRIPPED_HEADERS.has(lower)
  }

  /** Clean one header: drop stripped ones, neutralize the UA profile tag. */
  static #cleanHeader(key: string, value: string, guard: TransportGuards): string | undefined {
    if (this.#isStripped(key)) {
      guard.ctx.engine.counters.strippedHeaders += 1
      guard.#report(`removed header ${key}`)
      return undefined
    }
    if (key.toLowerCase() === 'user-agent') {
      const cleaned = value.replace(UA_PROFILE, '')
      if (cleaned !== value) {
        guard.ctx.engine.counters.strippedHeaders += 1
        return cleaned
      }
    }
    return value
  }

  /** The pathname of a fetch input, when resolvable. */
  static #pathOf(url: URL | string | undefined): string | undefined {
    if (url === undefined) return undefined
    try {
      return (url instanceof URL ? url : new URL(url)).pathname
    } catch {
      return undefined
    }
  }
}

/** URL → Node request options, keeping only what `http.request` reads. */
function urlToOptions(url: URL): Record<string, unknown> {
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port,
    path: `${url.pathname}${url.search}`,
  }
}

/**
 * Browser client for the curator settings routes owned by `@prism/prism-core`:
 * one typed read and one typed apply, with every response narrowed at this
 * wire boundary before the patrol panel renders it. Requests are
 * document-relative so a host mount prefix keeps working.
 * @module @prism/prism-memory/client/curator-api
 */

import type { CuratorSettingsApplyRequest, CuratorSettingsValue } from '@prism/prism-core'

/** Path prefix below the document every request addresses. */
const BASE = 'api/prism-core'

/** One curator operation failed; `code` names the failing layer. */
export class CuratorRequestError extends Error {
  /**
   * @param code - Host failure code, or the client-side validation code.
   * @param message - Operator-readable failure text.
   */
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'CuratorRequestError'
  }
}

/** The patrol panel's read and write. */
export interface CuratorApi {
  /** Read the live settings, revision, and row states. */
  readonly read: (signal?: AbortSignal) => Promise<CuratorSettingsValue>
  /** Apply one operator edit and answer the fresh settings. */
  readonly apply: (request: CuratorSettingsApplyRequest, signal?: AbortSignal) => Promise<CuratorSettingsValue>
}

/** One wire envelope as the Host serializes it. */
type CuratorEnvelope =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/**
 * Whether one decoded value is the curator response envelope.
 * @param value - decoded JSON value.
 * @returns true for either arm of the envelope.
 */
function isEnvelope(value: unknown): value is CuratorEnvelope {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (record.ok === true) return 'value' in record
  if (record.ok !== false || typeof record.error !== 'object' || record.error === null) return false
  const error = record.error as Record<string, unknown>
  return typeof error.code === 'string' && typeof error.message === 'string'
}

/**
 * Narrow one decoded value into the settings view.
 * @param value - decoded host value.
 * @returns the settings the patrol panel renders.
 */
function readValue(value: unknown): CuratorSettingsValue {
  if (typeof value !== 'object' || value === null) throw new CuratorRequestError('prism-core/invalid-response', 'the host answered with an invalid settings value')
  const record = value as Record<string, unknown>
  const rawHour = record.hour
  const hour = typeof rawHour === 'number' && Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 0
  const rows = record.rows
  return {
    enabled: record.enabled === true,
    hour,
    wikiAutoReview: record.wikiAutoReview === true,
    wikiPromotion: record.wikiPromotion === true,
    revision: typeof record.revision === 'number' ? record.revision : 0,
    rows: Array.isArray(rows)
      ? rows.map((row) => {
        const entry = typeof row === 'object' && row !== null ? row as Record<string, unknown> : {}
        return {
          title: typeof entry.title === 'string' ? entry.title : '',
          state: typeof entry.state === 'string' ? entry.state : '',
        }
      })
      : [],
  }
}

/**
 * Submit one request and narrow its envelope.
 * @param doFetch - the fetch to drive.
 * @param endpoint - route below the base path.
 * @param body - the JSON body.
 * @param signal - the caller's abort signal.
 * @returns the narrowed settings value.
 */
async function submit(
  doFetch: typeof fetch,
  endpoint: string,
  body: unknown,
  signal: AbortSignal | undefined,
): Promise<CuratorSettingsValue> {
  let response: Response
  try {
    response = await doFetch(`${BASE}/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    throw new CuratorRequestError('prism-core/network', cause instanceof Error ? cause.message : String(cause))
  }
  let decoded: unknown
  try {
    decoded = await response.json()
  } catch {
    throw new CuratorRequestError('prism-core/invalid-response', 'the host answered with an invalid envelope')
  }
  if (!isEnvelope(decoded)) throw new CuratorRequestError('prism-core/invalid-response', 'the host answered with an invalid envelope')
  if (!decoded.ok) throw new CuratorRequestError(decoded.error.code, decoded.error.message)
  return readValue(decoded.value)
}

/**
 * Build the patrol panel's client.
 * @param doFetch - the fetch implementation; tests stub it here.
 * @returns the read and write pair.
 */
export function createCuratorApi(doFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)): CuratorApi {
  return {
    read: signal => submit(doFetch, 'settings', {}, signal),
    apply: (request, signal) => submit(doFetch, 'settings-apply', request, signal),
  }
}

/**
 * Wire narrowing for the bots list route, shared by the settings section and
 * the bind wizard: a malformed body reads as empty, never crashes the page.
 *
 * @module @prism/prism-pocket/client/wire
 */

/** One role's wire view. */
export interface BotRoleView {
  readonly id: string
  readonly name?: string
  readonly persona?: string
  readonly sessionId?: string
  readonly chatId?: string
  readonly pairingCode: string
}

/** One channel's wire view, narrowed by {@link readBots}. */
export interface BotView {
  readonly channel: string
  readonly enabled: boolean
  readonly status: 'off' | 'starting' | 'online' | 'error'
  readonly detail?: string
  readonly setFields: ReadonlySet<string>
  readonly values: Readonly<Record<string, string>>
  readonly roles: readonly BotRoleView[]
  readonly callback?: boolean
}

const STATUSES: ReadonlySet<string> = new Set(['off', 'starting', 'online', 'error'])

/** Narrow the bots list body; a malformed body reads as an empty list. */
export function readBots(value: unknown): readonly BotView[] {
  const bots = objectOf(value)?.bots
  if (!Array.isArray(bots)) return []
  return bots.flatMap(bot => {
    const record = objectOf(bot)
    const channel = stringOf(record?.channel)
    if (channel === undefined) return []
    const status = typeof record?.status === 'string' && STATUSES.has(record.status)
      ? record.status as BotView['status']
      : 'off'
    const fields = Array.isArray(record?.fields) ? record.fields : []
    const setFields = new Set(fields
      .flatMap(field => typeof field === 'object' && field !== null && (field as { set?: unknown }).set === true
        ? [stringOf((field as { name?: unknown }).name) ?? '']
        : [])
      .filter(name => name.length > 0))
    const detail = stringOf(record?.detail)
    return [{
      channel,
      enabled: record?.enabled === true,
      status,
      ...(detail !== undefined ? { detail } : {}),
      setFields,
      values: readValues(record?.values),
      roles: readRoles(record?.roles),
      ...(stringOf(record?.callbackPath) !== undefined ? { callback: true } : {}),
    }]
  })
}

/**
 * Narrow one channel's roles out of a bots-list body; a malformed body reads
 * as none, and a role without an id or claim code is dropped.
 */
export function readRoles(value: unknown): readonly BotRoleView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(role => {
    const record = objectOf(role)
    const id = stringOf(record?.id)
    const pairingCode = stringOf(record?.pairingCode)
    if (id === undefined || pairingCode === undefined) return []
    const name = stringOf(record?.name)
    const persona = stringOf(record?.persona)
    const sessionId = stringOf(record?.sessionId)
    const chatId = stringOf(record?.chatId)
    return [{
      id,
      pairingCode,
      ...(name !== undefined ? { name } : {}),
      ...(persona !== undefined ? { persona } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(chatId !== undefined ? { chatId } : {}),
    }]
  })
}

/** Narrow one stored-values record; only string fields survive. */
export function readValues(value: unknown): Readonly<Record<string, string>> {
  const record = objectOf(value)
  if (record === undefined) return {}
  const values: Record<string, string> = {}
  for (const [name, entry] of Object.entries(record)) {
    const text = stringOf(entry)
    if (text !== undefined) values[name] = text
  }
  return values
}

/** Narrow the connector channels' account phases out of a bots-list body. */
export function readConnectorPhases(value: unknown): Readonly<Record<string, string>> {
  const connectors = objectOf(value)?.connectors
  if (!Array.isArray(connectors)) return {}
  const phases: Record<string, string> = {}
  for (const entry of connectors) {
    const record = objectOf(entry)
    const channel = stringOf(record?.channel)
    const phase = stringOf(record?.phase)
    if (channel !== undefined && phase !== undefined) phases[channel] = phase
  }
  return phases
}

/** `value as Record<string, unknown> | undefined` without an assertion ladder. */
export function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** Defined-string reader for optional wire fields. */
export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Defined-number reader for optional wire fields. */
export function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

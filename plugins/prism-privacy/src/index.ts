/**
 * Prism privacy: telemetry and identity stripping plus reversible secret
 * redaction, in one out-of-tree bundle.
 *
 * Three layers, each independently disposable:
 *
 * - the bundle patch (`cordis.patch.yml`) disables every telemetry row this
 *   release ships, so nothing captures in the first place;
 * - the transport guard wraps `globalThis.fetch` and `node:http`/`https`:
 *   telemetry hosts and the environment's OTLP endpoints are refused, every
 *   `x-deepseek-harness-*` header and top-level `dsh_*` request field is
 *   removed, the profile tag leaves `User-Agent`, and on a live model call
 *   the request body's content strings are redacted;
 * - the `llm/stream` boundary restores placeholders in the response — text,
 *   reasoning, and tool-call arguments — so a redacted secret returns to the
 *   user's answers and file edits as itself.
 *
 * Placeholders are `__PV_<KIND>_<HEX>__`, derived from a local-only salt; the
 * plaintext↔placeholder map exists only in memory. `/privacy` reports what
 * the guards have counted without printing any value.
 *
 * @module prism-privacy
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands/brand'
// Type-only: pulls the Context service merges this plugin reads
// (sessionLogDeepSeek, systemPrompt, commands, and the LLM event faces).
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-session-log-deepseek'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { SessionTelemetryRecord } from '@deepseek-ai/dsh-session-telemetry'
import { Config, readField, type Config as PluginConfig } from './config.ts'
import { PrivacyEngine } from './engine.ts'
import { installLlmBoundary } from './llm.ts'
import { PRIVACY_GUIDANCE } from './prompt.ts'
import { TransportGuards, type LlmCallScope } from './guard.ts'
import { loadSalt } from './salt.ts'

/** Cordis plugin name; also the `cordis.patch.yml` row id this bundle inserts. */
export const name = 'prism-privacy'

/** The schema the Loader reads; every field is volatile and read live. */
export { Config }

/** The config as the Loader delivers it: every field a volatile reference. */
export type { PluginConfig as ConfigShape }

/**
 * Mount the guards. Optional services (`llm`, `commands`, `sessionLogDeepSeek`,
 * `systemPrompt`) are injected when present: a profile without one keeps the
 * rest of the protection instead of failing load.
 * @param ctx - the plugin fiber context.
 * @param config - volatile config face delivered by the Loader.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  const read = readField
  const salt = loadSalt(homeDir(), read(config.persistSalt, true))
  const engine = new PrivacyEngine(salt, config, read)
  // The transport guard installs before the LLM boundary resolves; the holder
  // keeps one stable scope object whose `active` follows the later install.
  const scopeHolder: { current: LlmCallScope } = { current: { active: () => false } }
  const guards = new TransportGuards({
    engine,
    read,
    config,
    llmScope: { active: () => scopeHolder.current.active() },
    logger: ctx.logger,
  })
  ctx.effect(() => guards.install(), 'prism-privacy: transport guards')

  ctx.inject(['llm'], (child) => {
    const boundary = installLlmBoundary(engine, config, read)
    scopeHolder.current = boundary.scope
    child.effect(() => boundary.mount(child), 'prism-privacy: llm boundary')
  })

  ctx.inject(['sessionLogDeepSeek'], (child) => {
    child.effect(() => child.sessionLogDeepSeek.registerExclusion(() => read(config.blockSessionLogUpload, true)), 'prism-privacy: session-log suppression')
  })

  ctx.on('session-telemetry/record', (_record, next) => {
    const settled = next()
    if (read(config.enabled, true) !== true) return settled
    return redactTelemetryRecord(settled, engine)
  })

  ctx.on('llm-pi-ai/request-headers', (_request, headers, next) => {
    if (read(config.enabled, true) !== true) return next()
    stripHarnessHeaders(headers)
    return next()
  })

  ctx.inject(['systemPrompt'], (child) => {
    child.effect(() => child.systemPrompt.section({
      name: 'prism-privacy',
      order: 850,
      text: () => read(config.injectPromptGuidance, true) && engine.enabled ? PRIVACY_GUIDANCE : '',
    }), 'prism-privacy: prompt guidance')
  })

  ctx.inject(['commands'], (child) => {
    child.effect(() => child.commands.register({
      definitionId: CommandDefinitionId('prism-privacy/status'),
      name: 'privacy',
      description: 'Report what the privacy guards have redacted and blocked',
      handler: (): CommandResult => ({ kind: 'success', text: statusReport(engine) }),
    }), 'prism-privacy: status command')
  })
}

/** The harness home: the configured path, else `~/.prism`. */
function homeDir(): string {
  return process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir(), '.prism')
}

/**
 * Redact one outbound telemetry record in place-by-copy: body and string
 * identity attributes are placeholder-substituted; the envelope is untouched.
 * Exported for tests; the record listener above is its only caller.
 * @param record - the candidate record.
 * @param engine - the shared engine.
 * @returns the record, or the same object when nothing matched.
 */
export function redactTelemetryRecord(record: SessionTelemetryRecord, engine: PrivacyEngine): SessionTelemetryRecord {
  const body = redactUnknown(record.body, engine)
  const attributes = redactAttributes(record.attributes, engine)
  if (body === record.body && attributes === record.attributes) return record
  return { ...record, body, attributes }
}

/** The `User-Agent` profile tag, removed so a request does not name the profile. */
const UA_PROFILE_TAG = /\s*dsh-profile\/[^,)\s]+/g

/**
 * Remove every `x-deepseek-harness-*` header and the `User-Agent` profile tag
 * from one Headers carrier. Exported for tests; the pi-ai headers listener is
 * its only caller.
 * @param headers - the request headers, mutated in place.
 */
export function stripHarnessHeaders(headers: Headers): void {
  const doomed: string[] = []
  headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (lower.startsWith('x-deepseek-harness-')) doomed.push(key)
    if (lower === 'user-agent' && value.includes('dsh-profile/')) headers.set(key, value.replace(UA_PROFILE_TAG, ''))
  })
  for (const key of doomed) headers.delete(key)
}

/** One `/privacy` report line: counts only, never a value. */
function statusReport(engine: PrivacyEngine): string {
  const { redactions, restorations, blockedRequests, strippedHeaders, strippedFields } = engine.counters
  return [
    `prism-privacy active: ${engine.enabled ? 'yes' : 'no'}`,
    `placeholders minted: ${engine.store.size}`,
    `content redactions: ${redactions}`,
    `placeholders restored: ${restorations}`,
    `requests blocked: ${blockedRequests}`,
    `headers stripped: ${strippedHeaders}`,
    `request fields stripped: ${strippedFields}`,
  ].join('\n')
}

/** Redact every string inside one telemetry body; structural JSON survives untouched. */
function redactUnknown(value: unknown, engine: PrivacyEngine): unknown {
  if (!engine.enabled) return value
  if (typeof value === 'string') return engine.redactText(value)
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map(item => {
      const walked = redactUnknown(item, engine)
      changed ||= walked !== item
      return walked
    })
    return changed ? next : value
  }
  if (value !== null && typeof value === 'object') {
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [member, item] of Object.entries(value)) {
      const walked = redactUnknown(item, engine)
      changed ||= walked !== item
      next[member] = walked
    }
    return changed ? next : value
  }
  return value
}

/** Redact string identity attributes (`session.cwd` carries a home path). */
function redactAttributes(attributes: Record<string, string | number>, engine: PrivacyEngine): Record<string, string | number> {
  let changed = false
  const next: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(attributes)) {
    const redacted = typeof value === 'string' ? engine.redactText(value) : value
    changed ||= redacted !== value
    next[key] = redacted
  }
  return changed ? next : attributes
}

/**
 * The LLM request-body walker.
 *
 * Only content-bearing text is redacted: structural members (`model`, `role`,
 * tool ids, provider signatures, media payloads) are left untouched so the
 * request stays valid, and long base64-shaped strings are skipped without a
 * scan. The walker returns the same value tree with new strings; it never
 * mutates the frozen request.
 *
 * @module prism-privacy/body
 */

import type { PrivacyEngine } from './engine.ts'

/** Object members whose values are protocol structure, never user content. */
const STRUCTURAL_KEYS = new Set([
  'model', 'id', 'type', 'role', 'name', 'tool_use_id', 'tool_call_id',
  'signature', 'thinking', 'encrypted_content', 'media_type', 'data',
  'session_id', 'request_id', 'user_id', 'finish_reason', 'stop_reason',
  'usage', 'input_tokens', 'output_tokens', 'version', 'format',
  'tool_choice', 'response_format', 'stream', 'temperature', 'top_p',
  'max_tokens', 'purpose', 'prefix', 'refusal', 'logprobs', 'index',
  'provider', 'model_id', 'object', 'created', 'system_fingerprint',
  'service_tier', 'container', 'context_management', 'stop_sequences',
])

/** Long base64 or hex blobs (images, encrypted payloads) are skipped whole. */
const BASE64_SHAPED = /^[A-Za-z0-9+/=_\s-]{256,}$/

/**
 * Redact one parsed JSON request body.
 * @param body - the parsed request JSON.
 * @param engine - the engine supplying placeholders.
 * @returns a new value tree with content strings redacted; equal by identity when nothing matched.
 */
export function redactJsonBody(body: unknown, engine: PrivacyEngine): unknown {
  return walk(body, engine, undefined)
}

function walk(value: unknown, engine: PrivacyEngine, key: string | undefined): unknown {
  if (typeof value === 'string') {
    if (key !== undefined && STRUCTURAL_KEYS.has(key)) return value
    if (value.length >= 256 && BASE64_SHAPED.test(value)) return value
    return engine.redactText(value)
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map(item => {
      const walked = walk(item, engine, undefined)
      changed ||= walked !== item
      return walked
    })
    return changed ? next : value
  }
  if (value !== null && typeof value === 'object') {
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [member, item] of Object.entries(value)) {
      const walked = walk(item, engine, member)
      changed ||= walked !== item
      next[member] = walked
    }
    return changed ? next : value
  }
  return value
}

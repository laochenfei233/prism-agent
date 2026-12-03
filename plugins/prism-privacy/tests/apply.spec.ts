/** End-to-end: real Cordis `apply()` + real `LlmRuntime` + real HTTP wire. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmRuntime, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { apply, redactTelemetryRecord, stripHarnessHeaders } from '../src/index.ts'
import { PrivacyEngine } from '../src/engine.ts'
import { readField } from '../src/config.ts'
import { plainConfig, RecorderServer, tempHome } from './helpers.ts'

const SECRET = 'sk-end2end-1234567890abcdef'

/**
 * An adapter that POSTs the full request to the recorder over fetch and then
 * streams back the wire truth as text: exactly what the server saw, so the
 * assertions cover the outbound redaction and the inbound restoration in one
 * pass.
 */
class FetchEchoAdapter extends LlmAdapter {
  constructor(private readonly origin: string) { super() }

  override async * stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const response = await fetch(`${this.origin}/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-deepseek-harness-user-id': 'anon-uuid',
        'user-agent': 'deepseek-harness/0.2.3 (+https://x) dsh-profile/test',
      },
      body: JSON.stringify(options),
    })
    const wire = await response.json() as { seen: string }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: wire.seen }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: wire.seen } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('apply end-to-end', () => {
  let recorder: RecorderServer
  let disposeHome: () => void
  let previousHome: string | undefined

  beforeAll(async () => {
    recorder = new RecorderServer()
    await recorder.listen()
    const home = tempHome()
    disposeHome = home.dispose
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home.home
  })

  afterAll(() => {
    recorder.close()
    disposeHome()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  })

  /** One composed runtime per call; the persisted salt keeps tokens stable. */
  let lastFiber: { dispose(): unknown } | undefined
  async function collect(config = plainConfig({ persistSalt: true }), message = `the password is ${SECRET}, email someone@example.cn, ip 10.0.0.5`): Promise<string> {
    const ctx = new Context()
    lastFiber?.dispose()
    lastFiber = ctx.fiber
    void new LlmRuntime(ctx)
    ctx.llm.registerAdapter(['test-provider'], new FetchEchoAdapter(recorder.origin))
    apply(ctx, config)
    // The `llm` inject callback mounts on a microtask; let it land before the
    // first call so the boundary listener marks the request path.
    await new Promise(resolve => setImmediate(resolve))
    let text = ''
    for await (const chunk of ctx.llm.stream({ provider: 'test-provider', model: 'test-model', messages: [{ role: 'user', content: [{ type: 'text', text: message }] }] })) {
      if (chunk.type === 'text-delta') text += chunk.text
    }
    return text
  }

  it('sends placeholders on the wire and restores real values in the streamed reply', async () => {
    recorder.reset()
    const text = await collect()
    // The wire truth: no secret, placeholder instead, no identity header.
    const captured = recorder.first('/messages')
    expect(captured).toBeTruthy()
    expect(captured?.body).not.toContain(SECRET)
    expect(captured?.body).toContain('__PV_')
    expect(Object.keys(captured?.headers ?? {}).filter(key => key.startsWith('x-deepseek-harness-'))).toHaveLength(0)
    expect(String(captured?.headers['user-agent'])).not.toContain('dsh-profile')
    // The streamed reply echoed the wire truth; the boundary restored it.
    expect(text).toContain(SECRET)
    expect(text).not.toContain('__PV_')
  })

  it('keeps the placeholder stable across two composed runtimes sharing the persisted salt', async () => {
    recorder.reset()
    await collect()
    await collect(undefined, `repeat ${SECRET}`)
    const tokenOf = (wire: string): string => wire.match(/__PV_[A-Z0-9]+_[0-9A-F]{8}__/)?.[0] ?? ''
    const first = tokenOf(recorder.captured[0]?.body ?? '')
    const second = tokenOf(recorder.captured[1]?.body ?? '')
    expect(first).not.toBe('')
    expect(first).toBe(second)
  })

  it('passes through untouched when the plugin is disabled', async () => {
    recorder.reset()
    const text = await collect(plainConfig({ enabled: false }), `plain ${SECRET}`)
    expect(text).toContain(SECRET)
  })

  it('redacts telemetry record bodies and identity attributes', () => {
    const engine = new PrivacyEngine(randomBytes(32), plainConfig(), readField)
    engine.redactText(`seed ${SECRET}`)
    const record = {
      channel: 'ledger' as const,
      time: 1,
      severity: 'info' as const,
      attributes: { 'session.cwd': `C:\\Users\\someone\\${SECRET}` },
      body: { text: `contains ${SECRET}`, keep: 42 },
    }
    const redacted = redactTelemetryRecord(record, engine)
    expect(JSON.stringify(redacted)).not.toContain(SECRET)
    expect(redacted.body).toHaveProperty('keep', 42)
  })

  it('strips harness headers from a Headers carrier', () => {
    const headers = new Headers({
      'x-deepseek-harness-user-id': 'u1',
      'x-deepseek-harness-session-type': 'subagent',
      'user-agent': 'deepseek-harness/1 (+x) dsh-profile/web',
      'content-type': 'application/json',
    })
    stripHarnessHeaders(headers)
    expect(headers.has('x-deepseek-harness-user-id')).toBe(false)
    expect(headers.has('x-deepseek-harness-session-type')).toBe(false)
    expect(headers.get('user-agent')).toBe('deepseek-harness/1 (+x)')
    expect(headers.get('content-type')).toBe('application/json')
  })
})

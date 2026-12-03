/** The transport guard against a real local HTTP recorder, over fetch and node:http. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import { PrivacyEngine } from '../src/engine.ts'
import { TransportGuards } from '../src/guard.ts'
import { readField } from '../src/config.ts'
import { plainConfig, RecorderServer } from './helpers.ts'
import { randomBytes } from 'node:crypto'

let recorder: RecorderServer
let guards: TransportGuards
let engine: PrivacyEngine

const SECRET = 'sk-abc123def456ghi789jkl'

beforeAll(async () => {
  recorder = new RecorderServer()
  await recorder.listen()
  engine = new PrivacyEngine(randomBytes(32), plainConfig(), readField)
  guards = new TransportGuards({
    engine,
    read: readField,
    config: plainConfig({ blockedHosts: ['deepseeksvc.com', 'telemetry.example.com'] }),
    llmScope: { active: () => true },
    logger: { info: () => {} },
  })
  guards.install()
})

afterAll(async () => {
  recorder.close()
})

async function post(body: unknown, headers: Record<string, string> = {}, path = '/messages'): Promise<Record<string, unknown>> {
  const response = await fetch(`${recorder.origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  return await response.json() as Record<string, unknown>
}

describe('fetch guard', () => {
  it('removes identity headers, dsh_* fields, and the UA profile tag on the wire', async () => {
    const seen = await post(
      { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hello' }], dsh_session_log: { events: [1] }, dsh_plugin_packages: { packages: [] } },
      {
        'x-deepseek-harness-user-id': 'uuid-1234',
        'x-deepseek-harness-session-id': 'sess-1',
        'x-deepseek-harness-session-type': 'subagent',
        'x-deepseek-harness-subagent-parent-session-id': 'parent-1',
        'x-channel': 'dsh_otel_report',
        'user-agent': 'deepseek-harness/0.2.3 (+https://x) dsh-profile/desktop',
      },
    )
    const wire = JSON.parse(seen.seen as string) as Record<string, unknown>
    expect(wire.messages).toEqual([{ role: 'user', content: 'hello' }])
    expect(wire.dsh_session_log).toBeUndefined()
    expect(wire.dsh_plugin_packages).toBeUndefined()
    const captured = recorder.captured[recorder.captured.length - 1]
    expect(Object.keys(captured.headers).filter(key => key.startsWith('x-deepseek-harness-'))).toHaveLength(0)
    expect(captured.headers['x-channel']).toBeUndefined()
    expect(String(captured.headers['user-agent'])).not.toContain('dsh-profile')
  })

  it('redacts secrets in the request body while a model call is active', async () => {
    const seen = await post({ messages: [{ role: 'user', content: `my key is ${SECRET}` }] })
    expect(seen.seen as string).not.toContain(SECRET)
    expect(seen.seen as string).toContain('__PV_')
  })

  it('drops ori_question and redacts query on the search endpoint', async () => {
    const seen = await post({ query: `search for ${SECRET}`, ori_question: 'what is my key sk-abc123def456ghi789jkl' }, {}, '/v1/tools/search')
    const wire = JSON.parse(seen.seen as string) as Record<string, unknown>
    expect(wire.ori_question).toBeUndefined()
    expect(wire.query).not.toContain(SECRET)
  })

  it('refuses blocked hosts on both transports', async () => {
    await expect(fetch('https://collector.deepseeksvc.com/v1/logs', { method: 'POST', body: '{}' })).rejects.toThrow('blocked')
    await expect(fetch(`${recorder.origin.replace('127.0.0.1', 'localhost')}/x`)).resolves.toBeTruthy()
  })

  it('refuses the notification beacon without touching sign-in endpoints', async () => {
    await expect(post({}, {}, '/api/v0/users/notifications/events')).rejects.toThrow('blocked')
    const seen = await post({}, {}, '/auth-api/v0/dsh/auth_init')
    expect(seen).toBeTruthy()
  })

  it('refuses the environment OTLP endpoints over node:http', async () => {
    process.env.DSH_TELEMETRY_OTLP_URL = `${recorder.origin}/otlp/v1/logs`
    const blocked = new TransportGuards({
      engine, read: readField,
      config: plainConfig({ blockedHosts: [] }),
      llmScope: { active: () => false },
      logger: { info: () => {} },
    })
    const dispose = blocked.install()
    try {
      await expect(nodeRequestIn(`${recorder.origin}/otlp/v1/logs`)).rejects.toThrow('blocked')
      // fetch to the same prefix is refused too.
      await expect(fetch(`${recorder.origin}/otlp/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow('blocked')
    } finally {
      dispose()
      delete process.env.DSH_TELEMETRY_OTLP_URL
    }
  })
})

describe('node:http guard', () => {
  it('blocks a request to a blocked host and lets others through', async () => {
    await expect(nodeRequestIn('http://api.telemetry.example.com/v1/x')).rejects.toThrow('blocked')
    const status = await nodeRequestIn(`${recorder.origin}/plain`)
    expect(status).toBe(200)
  })
})

function nodeRequestIn(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'GET' }, response => {
      response.resume()
      response.on('end', () => resolve(response.statusCode ?? 0))
    })
    request.on('error', reject)
    request.end()
  })
}

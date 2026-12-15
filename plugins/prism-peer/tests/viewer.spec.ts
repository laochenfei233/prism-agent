import { describe, expect, it } from 'vitest'
import vm from 'node:vm'
import { VIEWER_CARRIER_SCRIPT } from '../src/viewer.ts'

type Transport = {
  fetch(input: string | URL, init?: RequestInit): Promise<Response>
  openStream(endpoint: string, payload: unknown, signal: AbortSignal, uplink?: AsyncIterable<unknown>): AsyncIterable<unknown>
}

function transportOf(context: vm.Context): Transport {
  const value: unknown = Reflect.get(context, '__DSH_TRANSPORT__')
  if (value === null || typeof value !== 'object') throw new Error('transport missing')
  const candidate = value as Record<string, unknown>
  if (typeof candidate.fetch !== 'function' || typeof candidate.openStream !== 'function') throw new Error('transport invalid')
  return { fetch: candidate.fetch as Transport['fetch'], openStream: candidate.openStream as Transport['openStream'] }
}

describe('viewer carrier script', () => {
  it('routes unary calls through the local forward endpoint', async () => {
    const calls: Array<{ input: string; body: Record<string, unknown> }> = []
    const responseBody = Buffer.from(JSON.stringify({
      type: 'server-response', rpcId: 'r1', result: { ok: true, value: { items: [] } },
    })).toString('base64')
    const nativeFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const path = new URL(String(input), 'http://localhost/').pathname
      calls.push({ input: path, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return Response.json({ status: 200, headers: { 'content-type': 'application/json' }, body: responseBody })
    }
    const context = vm.createContext({
      fetch: nativeFetch, location: { href: 'http://localhost/?prism-peer=device-b', origin: 'http://localhost' },
      document: { baseURI: 'http://localhost/?prism-peer=device-b' }, URL, URLSearchParams, Response, crypto, Uint8Array,
      atob, TextDecoder,
    })
    vm.runInContext(VIEWER_CARRIER_SCRIPT, context)
    const transport = transportOf(context)
    const response = await transport.fetch('api/session/list', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method: 'session/list', payload: {} }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ result: { ok: true, value: { items: [] } } })
    expect(calls).toHaveLength(1)
    const first = calls[0]
    if (first === undefined) throw new Error('forward call missing')
    expect(first.input).toBe('/api/peer/forward')
    expect(first.body).toMatchObject({ deviceId: 'device-b', path: '/api/session/list', method: 'POST' })
  })

  it('polls remote stream next and cancels in finally', async () => {
    const operations: string[] = []
    const nativeFetch = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as { op: string }
      operations.push(body.op)
      return Response.json(body.op === 'open' || body.op === 'cancel'
        ? { ok: true }
        : { done: true })
    }
    const context = vm.createContext({
      fetch: nativeFetch, location: { href: 'http://localhost/?prism-peer=device-b', origin: 'http://localhost' },
      document: { baseURI: 'http://localhost/?prism-peer=device-b' }, URL, URLSearchParams, Response, crypto, Uint8Array,
      atob, TextDecoder,
    })
    vm.runInContext(VIEWER_CARRIER_SCRIPT, context)
    const transport = transportOf(context)
    const controller = new AbortController()
    const values: unknown[] = []
    for await (const value of transport.openStream('$events', {}, controller.signal)) values.push(value)
    expect(values).toEqual([])
    expect(operations).toEqual(['open', 'next', 'cancel'])
  })
})

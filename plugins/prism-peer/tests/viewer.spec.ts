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
    const remoteEnvelope = {
      type: 'server-response', rpcId: 'r1', result: { ok: true, value: { items: [] } },
    }
    const nativeFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const path = new URL(String(input), 'http://localhost/').pathname
      calls.push({ input: path, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return Response.json(remoteEnvelope)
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

  it('isolates persisted viewer storage per device', () => {
    const backing = new Map<string, string>()
    const storageClass = (): new () => {
      readonly length: number
      key(index: number): string | null
      getItem(key: string): string | null
      setItem(key: string, value: string): void
      removeItem(key: string): void
      clear(): void
    } => class {
      get length(): number { return backing.size }
      key(index: number): string | null { return [...backing.keys()][index] ?? null }
      getItem(key: string): string | null { return backing.get(key) ?? null }
      setItem(key: string, value: string): void { backing.set(String(key), String(value)) }
      removeItem(key: string): void { backing.delete(String(key)) }
      clear(): void { backing.clear() }
    }
    const run = (device: string) => {
      const Storage = storageClass()
      const localStorage = new Storage()
      const context = vm.createContext({
        fetch: async () => Response.json({}), location: { href: `http://localhost/?prism-peer=${device}`, origin: 'http://localhost' },
        document: { baseURI: `http://localhost/?prism-peer=${device}` }, URL, URLSearchParams, Response, crypto, Uint8Array,
        atob, TextDecoder, Storage, localStorage,
      })
      vm.runInContext(VIEWER_CARRIER_SCRIPT, context)
      return localStorage
    }
    const a = run('device-a')
    const b = run('device-b')
    a.setItem('dsh.sessions.current', '{"sessionId":"s1"}')
    b.setItem('dsh.sessions.current', '{"sessionId":"s2"}')
    a.setItem('dsh.workspace.view.v5', '{}')
    expect(a.getItem('dsh.sessions.current')).toBe('{"sessionId":"s1"}')
    expect(b.getItem('dsh.sessions.current')).toBe('{"sessionId":"s2"}')
    expect(a.length).toBe(2)
    const firstKey = a.key(0)
    expect(firstKey).not.toContain('prism-peer:')
    expect(a.getItem(firstKey ?? '')).not.toBeNull()
    expect([...backing.keys()].sort()).toEqual([
      'prism-peer:device-a:dsh.sessions.current',
      'prism-peer:device-a:dsh.workspace.view.v5',
      'prism-peer:device-b:dsh.sessions.current',
    ])
    backing.set('unrelated', 'keep')
    a.clear()
    expect(a.length).toBe(0)
    expect(backing.get('unrelated')).toBe('keep')
    expect(b.getItem('dsh.sessions.current')).toBe('{"sessionId":"s2"}')
  })

  it('surfaces Host refusal messages as RPC failures instead of bare HTTP errors', async () => {
    const nativeFetch = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as { path: string }
      if (body.path === '/api/session/list') {
        return Response.json({ error: 'prism-peer: call outcome is unknown' }, { status: 502 })
      }
      return Response.json({})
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
      body: JSON.stringify({ type: 'client-request', rpcId: 'r9', method: 'session/list', payload: {} }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      type: 'server-response', rpcId: 'r9',
      result: { ok: false, error: { code: 'gateway/internal', message: 'prism-peer: call outcome is unknown', details: {} } },
    })
  })

  it('accepts an initial session and parent open-session messages', () => {
    const messageListeners: Array<(event: { origin: string; data: unknown }) => void> = []
    const dispatched: Array<{ type: string; detail: unknown }> = []
    class FakeCustomEvent {
      readonly type: string
      readonly detail: unknown
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type
        this.detail = init?.detail
      }
    }
    const context = vm.createContext({
      fetch: async () => Response.json({}),
      location: { href: 'http://localhost/?prism-peer=device-b&prism-peer-session=s0', origin: 'http://localhost' },
      document: { baseURI: 'http://localhost/?prism-peer=device-b&prism-peer-session=s0' },
      URL, URLSearchParams, Response, crypto, Uint8Array, atob, TextDecoder,
      addEventListener: (type: string, listener: (event: { origin: string; data: unknown }) => void) => {
        if (type === 'message') messageListeners.push(listener)
      },
      CustomEvent: FakeCustomEvent,
      dispatchEvent: (event: { type: string; detail: unknown }) => { dispatched.push(event); return true },
    })
    vm.runInContext(VIEWER_CARRIER_SCRIPT, context)
    const viewer = (context as { __PRISM_PEER_VIEWER__?: { takeSession(): string | null; peekSession(): string | null } }).__PRISM_PEER_VIEWER__
    if (viewer === undefined) throw new Error('viewer handle missing')
    expect(viewer.takeSession()).toBe('s0')
    expect(viewer.peekSession()).toBeNull()
    const listener = messageListeners[0]
    if (listener === undefined) throw new Error('message listener missing')
    listener({ origin: 'http://evil.test', data: { type: 'prism-peer:open-session', deviceId: 'device-b', sessionId: 's-evil' } })
    expect(viewer.peekSession()).toBeNull()
    listener({ origin: 'http://localhost', data: { type: 'prism-peer:open-session', deviceId: 'device-b', sessionId: 's1' } })
    expect(dispatched).toEqual([{ type: 'prism-peer:session-request', detail: 's1' }])
    expect(viewer.takeSession()).toBe('s1')
  })
})

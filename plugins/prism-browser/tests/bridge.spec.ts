import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { BrowserBridgeError, BrowserExtensionBridge } from '../src/bridge.ts'
import { BROWSER_PROTOCOL_VERSION, isRecord } from '../src/protocol.ts'
import { BROWSER_WS_PATH } from '../src/routes.ts'
import { authorizeBridgeUpgrade, PairingTokenStore } from '../src/token.ts'

const EXT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const EXT_ORIGIN = `chrome-extension://${EXT_ID}`

function parseMsg(raw: unknown): Record<string, unknown> {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed)) throw new Error('Expected JSON object frame')
  return parsed
}

describe('BrowserExtensionBridge over real loopback WebSocket', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  async function startHarness(overrides?: { leaseTtlMs?: number; commandTimeoutMs?: number }) {
    const dir = await mkdtemp(join(tmpdir(), 'prism-browser-bridge-'))
    const store = await PairingTokenStore.loadOrCreate(join(dir, 'token'))
    const bridge = new BrowserExtensionBridge({
      leaseTtlMs: overrides?.leaseTtlMs ?? 6_000,
      commandTimeoutMs: overrides?.commandTimeoutMs ?? 5_000,
      handshakeTimeoutMs: 1_500,
      closeAckGraceMs: 1_000,
    })
    const server: Server = createServer((_req, res) => {
      res.writeHead(404).end()
    })
    server.on('upgrade', (req, socket, head) => {
      const target = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (target.pathname !== BROWSER_WS_PATH) {
        socket.destroy()
        return
      }
      const admission = authorizeBridgeUpgrade({
        headers: req.headers,
        method: req.method,
        url: target,
        transport: 'upgrade',
      }, store)
      if (admission.kind === 'deny') {
        socket.end(`HTTP/1.1 ${String(admission.status)} Denied\r\nConnection: close\r\n\r\n`)
        return
      }
      bridge.handleUpgrade(req, socket, head)
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => { resolve() })
    })
    const port = (server.address() as AddressInfo).port
    cleanups.push(async () => {
      await bridge.close()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      await rm(dir, { recursive: true, force: true })
    })
    return {
      bridge,
      store,
      wsUrl: `ws://127.0.0.1:${String(port)}${BROWSER_WS_PATH}?token=${store.token}`,
      badTokenUrl: `ws://127.0.0.1:${String(port)}${BROWSER_WS_PATH}?token=${'0'.repeat(64)}`,
    }
  }

  async function connectClient(url: string, headers: Record<string, string> = { Origin: EXT_ORIGIN }): Promise<WebSocket> {
    const ws = new WebSocket(url, { headers })
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate()
      }
    })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    return ws
  }

  it('rejects bad origins and invalid tokens at the HTTP upgrade boundary', async () => {
    const { wsUrl, badTokenUrl } = await startHarness()

    await expect(connectClient(wsUrl, { Origin: 'https://evil.example' })).rejects.toThrow(/403/u)
    await expect(connectClient(badTokenUrl, { Origin: EXT_ORIGIN })).rejects.toThrow(/401/u)
  })

  it('closes sockets that send an invalid hello frame', async () => {
    const { wsUrl } = await startHarness()
    const ws = await connectClient(wsUrl)
    const closed = new Promise<number>((resolve) => {
      ws.once('close', (code: number) => { resolve(code) })
    })
    ws.send(JSON.stringify({ type: 'not_hello' }))
    expect(await closed).toBe(4002)
  })

  it('completes handshake, multiplexes channels, renews leases, cancels commands, and handles disconnect', async () => {
    const { bridge, wsUrl } = await startHarness({ leaseTtlMs: 3_000 })
    const ws = await connectClient(wsUrl)

    const frames: Record<string, unknown>[] = []
    const ackPromise = new Promise<Record<string, unknown>>((resolve) => {
      ws.once('message', (data) => { resolve(parseMsg(data)) })
    })
    ws.send(JSON.stringify({
      type: 'provider_hello',
      protocol: BROWSER_PROTOCOL_VERSION,
      extension_id: EXT_ID,
      extension_version: '0.1.0',
      browser_family: 'chrome',
      browser_name: 'Google Chrome',
    }))
    const ack = await ackPromise
    expect(ack['type']).toBe('provider_hello_ack')
    expect(ack['protocol']).toBe(BROWSER_PROTOCOL_VERSION)
    expect(bridge.connected).toBe(true)
    expect(bridge.browserView()?.browserName).toBe('Google Chrome')

    ws.on('message', (data) => {
      const msg = parseMsg(data)
      frames.push(msg)
      if (msg['type'] === 'command' && msg['method'] === 'tabs.list') {
        ws.send(JSON.stringify({
          type: 'provider_result',
          command_id: msg['command_id'],
          ok: true,
          result: [{ id: '1', generation: 1, url: 'https://example.com/', title: 'Example', selected: true, windowFocused: true }],
        }))
      } else if (msg['type'] === 'command' && msg['method'] === 'tabs.fail') {
        ws.send(JSON.stringify({
          type: 'provider_result',
          command_id: msg['command_id'],
          ok: false,
          error: { code: 'claim_required', message: 'claim first', retryable: false, outcome: 'not_started' },
        }))
      } else if (msg['type'] === 'channel_close') {
        ws.send(JSON.stringify({
          type: 'channel_close_ack',
          channel_epoch: msg['channel_epoch'],
          released_leases: 1,
          cleared_observations: 0,
          aborted_commands: 0,
        }))
      }
    })

    const epochA = bridge.openChannel('sess-a')
    const epochB = bridge.openChannel('sess-b')
    expect(bridge.browserView()?.activeSessions).toBe(2)

    const list = await bridge.sendCommand(epochA, 'tabs.list', {}, new AbortController().signal)
    expect(list).toEqual([{ id: '1', generation: 1, url: 'https://example.com/', title: 'Example', selected: true, windowFocused: true }])

    await expect(
      bridge.sendCommand(epochB, 'tabs.fail', {}, new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'BROWSER_COMMAND_FAILED',
      wireCode: 'claim_required',
    })

    // Cancellation sends wire cancel frame and rejects cleanly.
    const ac = new AbortController()
    const hung = bridge.sendCommand(epochA, 'tab.slow', {}, ac.signal)
    ac.abort(new Error('user cancelled'))
    await expect(hung).rejects.toThrow('user cancelled')
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(frames.some(f => f['type'] === 'cancel' && f['channel_epoch'] === epochA)).toBe(true)

    // Periodic renew fires for active channel (interval = leaseTtlMs / 3 = 1000ms).
    await new Promise(resolve => setTimeout(resolve, 1_150))
    expect(frames.some(f => f['type'] === 'channel_renew' && f['channel_epoch'] === epochA)).toBe(true)

    // Explicit channel close receives ack and decrements session count.
    await bridge.closeChannel(epochA)
    expect(bridge.isChannelActive(epochA)).toBe(false)
    expect(bridge.browserView()?.activeSessions).toBe(1)

    // Token rotation disconnects socket with 4001 and fails in-flight commands.
    const closedCode = new Promise<number>((resolve) => {
      ws.once('close', (code: number) => { resolve(code) })
    })
    const inflight = bridge.sendCommand(epochB, 'tab.never_replies', {}, new AbortController().signal)
    const inflightAssertion = expect(inflight).rejects.toBeInstanceOf(BrowserBridgeError)
    bridge.disconnectAll(4001, 'token_rotated')
    await inflightAssertion
    expect(await closedCode).toBe(4001)
    expect(bridge.connected).toBe(false)
  })
})

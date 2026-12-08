import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LocalAttachmentStore } from '@deepseek-ai/dsh-attachment-local'
import BrowserUseRegistry from '@deepseek-ai/dsh-browser-use'
import type { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/types'
import * as ClientConnection from '@deepseek-ai/dsh-client-connection'
import { WebServer } from '@deepseek-ai/dsh-host-webserver'
import { LlmAdapter, LlmRuntime, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { renderPrompt, SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as PrismBrowser from '../src/index.ts'
import { BROWSER_PROTOCOL_VERSION } from '../src/protocol.ts'
import { BROWSER_ROTATE_TOKEN_PATH, BROWSER_STATUS_PATH } from '../src/routes.ts'

/** Valid 1x1 transparent PNG encoded as canonical base64. */
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const EXT_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const EXT_ORIGIN = `chrome-extension://${EXT_ID}`
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function createFakeAgent(rootCtx: Context, id: string, model: string): Agent {
  const child = rootCtx.extend()
  const agent = {
    id: brandString<SessionId>(id),
    ctx: child,
    options: { provider: 'test-provider', model },
    session: {
      id: brandString<SessionId>(`session-${id}`),
      requestHeader: () => ({ config: { provider: 'test-provider', model } }),
    },
  }
  return agent as Agent
}

describe('@prism/prism-browser real Cordis composition integration', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  async function mountStack() {
    const dir = await mkdtemp(join(tmpdir(), 'prism-browser-int-'))
    const ctx = new Context()

    const liveAgents = new Map<SessionId, Agent>()
    ctx.provide('agents', {
      get: (id: SessionId) => liveAgents.get(id),
    } as Context['agents'])

    await ctx.plugin(LlmRuntime)
    class TestLlmAdapter extends LlmAdapter {
      async *stream(): AsyncIterable<never> {
        // Unused in tool-dispatch tests.
      }

      override async resolveModel(provider: string, model: string) {
        return {
          provider,
          id: model,
          name: model,
          contextWindow: 128_000,
          inputModalities: model === 'vision-model' ? (['text', 'image'] as const) : (['text'] as const),
        }
      }
    }
    ctx.get('llm')!.registerAdapter(['test-provider'], new TestLlmAdapter())

    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(BrowserUseRegistry)
    await ctx.plugin(LocalAttachmentStore, { dshHome: dir })
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(ClientConnection, { trustedHosts: [] })

    const connection = ctx.get('connection')!
    const webServer = ctx.get('webServer')!
    const tools = ctx.get('tools')!
    const browserUse = ctx.get('browserUse')!
    const systemPrompt = ctx.get('systemPrompt')!

    // Register a simple test owner authentication provider so `/api/prism-browser/*` routes work end-to-end.
    const ownerPeer = connection.createPeer({ principal: { kind: 'owner' } })
    ctx.get('connection.authentication')!.register({
      authenticate(request) {
        const headers = request.headers
        const cookie = headers instanceof Headers ? headers.get('cookie') : headers['cookie']
        return cookie === 'test-owner=1' ? ownerPeer : undefined
      },
    })

    const browserFiber = ctx.plugin(PrismBrowser, {
      tokenFile: join(dir, 'token'),
      leaseTtlMs: 10_000,
      commandTimeoutMs: 5_000,
    })
    await browserFiber.await()

    cleanups.push(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    return { ctx, liveAgents, browserFiber, tools, browserUse, systemPrompt, origin: webServer.getOrigin() }
  }

  it('registers all 11 tools, guidance, browserUse slot, enforces auth & screenshot admission, and cleans up completely on dispose', async () => {
    const { ctx, liveAgents, browserFiber, tools, browserUse, systemPrompt, origin } = await mountStack()

    // 1. All 11 browser_* tools and browserUse slot are registered.
    const schemas = tools.schemas()
    const toolNames = schemas.map(s => s.name).sort()
    expect(toolNames).toEqual([
      'browser_claim',
      'browser_click',
      'browser_close',
      'browser_dom',
      'browser_keypress',
      'browser_navigate',
      'browser_open',
      'browser_screenshot',
      'browser_scroll',
      'browser_tabs',
      'browser_type',
    ])
    expect(browserUse.providerName).toBe('prism-browser')
    expect(() => browserUse.register(brandString<BrowserUseProviderName>('other'))).toThrow(/already registered/u)

    const assembledPrompt = renderPrompt(await systemPrompt.assemble({}))
    expect(assembledPrompt).toContain('Prism Browser tools')

    // 2. Owner HTTP status route returns pairing URL and disconnected status.
    const statusRes = await fetch(`${origin}${BROWSER_STATUS_PATH}`, {
      headers: { cookie: 'test-owner=1' },
    })
    expect(statusRes.status).toBe(200)
    const statusBody = await statusRes.json() as PrismBrowser.BrowserExtensionStatus
    expect(statusBody.connected).toBe(false)
    expect(statusBody.pairingUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/prism-browser\/ws\?token=[0-9a-f]{64}$/u)
    expect(statusBody.extensionPath).toBe(join(PKG_ROOT, 'extension'))

    // Unauthenticated HTTP request to status route is denied (401).
    const unauthStatus = await fetch(`${origin}${BROWSER_STATUS_PATH}`)
    expect(unauthStatus.status).toBe(401)

    const runTool = async (callId: string, name: string, args: Record<string, unknown>, agent?: Agent) => {
      const batch = await tools.execute({
        calls: [{ type: 'tool-call', id: brandString<ToolCallId>(callId), name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        ...(agent === undefined ? {} : { agent }),
      })
      return batch.results[0]!.result
    }

    // 3. Calling browser tool without a live Agent fails with ToolContextUnavailableError.
    const noAgentResult = await runTool('call-0', 'browser_tabs', {})
    expect(noAgentResult.isError).toBe(true)
    expect(noAgentResult.error?.info?.code).toBe('TOOL_CONTEXT_UNAVAILABLE')

    // 4. Calling browser tool while extension is disconnected returns BROWSER_EXTENSION_NOT_CONNECTED.
    const visionAgent = createFakeAgent(ctx, 'agent-vision', 'vision-model')
    liveAgents.set(visionAgent.id, visionAgent)
    const disconnectedResult = await runTool('call-1', 'browser_tabs', {}, visionAgent)
    expect(disconnectedResult.isError).toBe(true)
    expect(disconnectedResult.error?.info?.code).toBe('BROWSER_EXTENSION_NOT_CONNECTED')

    // 5. Connect simulated extension over REAL WebServer `/prism-browser/ws`.
    // Probe raw HTTP upgrade responses to confirm malicious web origin gets 403 and wrong token gets 401.
    const probeUpgrade = (wsHref: string, originHeader: string): Promise<string> => {
      const target = new URL(wsHref)
      return new Promise((resolve, reject) => {
        const sock = createConnection(Number(target.port), target.hostname)
        let data = ''
        sock.once('error', reject)
        sock.on('data', (chunk) => { data += chunk.toString('utf8') })
        sock.once('end', () => { resolve(data) })
        sock.once('connect', () => {
          sock.write(
            `GET ${target.pathname}${target.search} HTTP/1.1\r\n`
            + `Host: ${target.host}\r\n`
            + `Origin: ${originHeader}\r\n`
            + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
          )
        })
      })
    }
    expect(await probeUpgrade(statusBody.pairingUrl!, 'https://evil.example')).toMatch(/^HTTP\/1\.1 403 Forbidden/u)
    const badUrl = statusBody.pairingUrl!.replace(/token=[0-9a-f]+/u, `token=${'0'.repeat(64)}`)
    expect(await probeUpgrade(badUrl, EXT_ORIGIN)).toMatch(/^HTTP\/1\.1 401 Unauthorized/u)

    const ws = new WebSocket(statusBody.pairingUrl!, { headers: { Origin: EXT_ORIGIN } })
    cleanups.push(async () => { if (ws.readyState === WebSocket.OPEN) ws.terminate() })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    const ack = new Promise<void>((resolve) => {
      ws.once('message', (raw) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>
        if (msg['type'] === 'provider_hello_ack') resolve()
      })
    })
    ws.send(JSON.stringify({
      type: 'provider_hello',
      protocol: BROWSER_PROTOCOL_VERSION,
      extension_id: EXT_ID,
      extension_version: '0.1.0',
      browser_family: 'chrome',
      browser_name: 'Google Chrome',
    }))
    await ack

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>
      if (msg['type'] === 'command') {
        const method = msg['method']
        if (method === 'tabs.new') {
          ws.send(JSON.stringify({
            type: 'provider_result',
            command_id: msg['command_id'],
            ok: true,
            result: { id: '42', generation: 1, url: 'https://example.com/', title: 'Example', selected: false, windowFocused: true },
          }))
        } else if (method === 'dom.snapshot') {
          ws.send(JSON.stringify({
            type: 'provider_result',
            command_id: msg['command_id'],
            ok: true,
            result: '<button node_id="1">Sign in</button>',
          }))
        } else if (method === 'tab.screenshot') {
          ws.send(JSON.stringify({
            type: 'provider_result',
            command_id: msg['command_id'],
            ok: true,
            result: { data: TINY_PNG_BASE64, mimeType: 'image/png', width: 1, height: 1 },
          }))
        } else if (method === 'tabs.finalize') {
          ws.send(JSON.stringify({
            type: 'provider_result',
            command_id: msg['command_id'],
            ok: true,
            result: { closed: ['42'], released: [] },
          }))
        } else {
          ws.send(JSON.stringify({ type: 'provider_result', command_id: msg['command_id'], ok: true, result: null }))
        }
      } else if (msg['type'] === 'channel_close') {
        ws.send(JSON.stringify({
          type: 'channel_close_ack',
          channel_epoch: msg['channel_epoch'],
          released_leases: 0,
          cleared_observations: 0,
          aborted_commands: 0,
        }))
      }
    })

    // 6. Execute browser_open, browser_dom, and browser_screenshot (admitted durable image block!).
    const openRes = await runTool('call-2', 'browser_open', { url: 'https://example.com/' }, visionAgent)
    expect(openRes.isError).toBe(false)

    const domRes = await runTool('call-3', 'browser_dom', { tab_id: '42' }, visionAgent)
    expect(domRes.isError).toBe(false)
    expect(domRes.content[0]).toEqual({ type: 'text', text: '<button node_id="1">Sign in</button>' })

    const shotVision = await runTool('call-4', 'browser_screenshot', { tab_id: '42', format: 'png' }, visionAgent)
    expect(shotVision.isError).toBe(false)
    expect(shotVision.content.some(b => b.type === 'image')).toBe(true)
    expect(JSON.stringify(shotVision.content)).not.toContain(TINY_PNG_BASE64)

    // Text-only model receives diagnostic text instead of an image block.
    const textAgent = createFakeAgent(ctx, 'agent-text', 'text-only-model')
    liveAgents.set(textAgent.id, textAgent)
    const shotText = await runTool('call-5', 'browser_screenshot', { tab_id: '42', format: 'png' }, textAgent)
    expect(shotText.isError).toBe(false)
    expect(shotText.content.some(b => b.type === 'image')).toBe(false)
    expect(shotText.content[0]).toMatchObject({ type: 'text' })
    expect((shotText.content[0] as { text: string }).text).toContain('does not declare image input')

    // 7. Rotate token over HTTP route disconnects the extension socket with 4001.
    const wsClosed = new Promise<number>((resolve) => { ws.once('close', (code: number) => { resolve(code) }) })
    const rotateRes = await fetch(`${origin}${BROWSER_ROTATE_TOKEN_PATH}`, {
      method: 'POST',
      headers: { cookie: 'test-owner=1' },
    })
    expect(rotateRes.status).toBe(200)
    const rotatedBody = await rotateRes.json() as PrismBrowser.BrowserExtensionStatus
    expect(rotatedBody.tokenFingerprint).not.toBe(statusBody.tokenFingerprint)
    expect(rotatedBody.connected).toBe(false)
    expect(await wsClosed).toBe(4001)

    // 8. Disposing the plugin fiber removes all tools, guidance, and browserUse registration cleanly.
    await browserFiber.dispose()
    expect(tools.schemas().filter(s => s.name.startsWith('browser_'))).toHaveLength(0)
    expect(browserUse.providerName).toBeUndefined()
    const afterPrompt = renderPrompt(await systemPrompt.assemble({}))
    expect(afterPrompt).not.toContain('Prism Browser tools')
  })

  it('ships a valid MV3 extension manifest whose referenced assets exist and a baseline-only client bundle', async () => {
    const manifestPath = join(PKG_ROOT, 'extension', 'manifest.json')
    const raw = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
    expect(raw['manifest_version']).toBe(3)
    expect(raw['default_locale']).toBe('en')
    const bg = raw['background'] as Record<string, unknown>
    expect(bg['service_worker']).toBe('background.js')
    expect(bg['type']).toBe('module')
    const perms = raw['permissions'] as string[]
    expect(perms).toEqual(expect.arrayContaining(['tabs', 'tabGroups', 'scripting', 'webNavigation', 'debugger', 'alarms', 'storage']))
    expect(perms).not.toContain('cookies')
    expect(raw['host_permissions']).toEqual(['http://*/*', 'https://*/*'])

    for (const rel of [
      'extension/background.js',
      'extension/popup.js',
      'extension/popup.html',
      'extension/popup.css',
      'extension/icons/icon-16.png',
      'extension/icons/icon-32.png',
      'extension/icons/icon-48.png',
      'extension/icons/icon-128.png',
      'extension/_locales/en/messages.json',
      'extension/_locales/zh_CN/messages.json',
      'lib/index.js',
      'lib/client.js',
    ]) {
      await access(join(PKG_ROOT, rel))
    }

    // Verify client bundle only requests shell-baseline externals and registers the settings.section slot.
    const clientCode = await readFile(join(PKG_ROOT, 'lib', 'client.js'), 'utf8')
    expect(clientCode).toMatch(/window\.__ModuleLoader__\.load\(\{\s*id:\s*"@prism\/prism-browser"/u)
    const allowedBaseline = new Set([
      'react',
      'react/jsx-runtime',
      'react-dom',
      'react-dom/client',
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-client-store',
      '@deepseek-ai/dsh-client-ui-slots',
      '@deepseek-ai/dsh-client-ui-primitives',
    ])
    const requiredSpecs = [...clientCode.matchAll(/\brequire\(["']([^"']+)["']\)/gu)].map(m => m[1]!)
    expect(requiredSpecs.length).toBeGreaterThan(0)
    for (const spec of requiredSpecs) {
      expect(allowedBaseline.has(spec)).toBe(true)
    }
  })
})

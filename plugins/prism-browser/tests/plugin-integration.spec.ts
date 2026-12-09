import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { get as httpGet, type IncomingMessage } from 'node:http'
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
import {
  BROWSER_ICON_PATH,
  BROWSER_OPEN_FOLDER_PATH,
  BROWSER_OPEN_PAGE_PATH,
  BROWSER_PAIRING_CODE_PATH,
  BROWSER_ROTATE_TOKEN_PATH,
  BROWSER_STATUS_PATH,
  BROWSER_TOGGLE_PATH,
  BROWSER_WS_PATH,
} from '../src/routes.ts'

/** Valid 1x1 transparent PNG encoded as canonical base64. */
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
/** Valid 1x1 baseline JPEG encoded as canonical base64. */
const TINY_JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
const EXT_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const EXT_ORIGIN = `chrome-extension://${EXT_ID}`
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function createFakeAgent(rootCtx: Context, id: string, model: string): Promise<Agent> {
  let agentCtx!: Context
  const fiber = rootCtx.plugin({
    name: `test-agent-${id}`,
    apply(inner: Context) {
      agentCtx = inner
    },
  })
  await fiber.await()
  const agent = {
    id: brandString<SessionId>(id),
    ctx: agentCtx,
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

    return { ctx, liveAgents, browserFiber, tools, browserUse, systemPrompt, origin: webServer.getOrigin(), homeDir: dir }
  }

  it('registers all 11 tools, guidance, browserUse slot, enforces auth & screenshot admission, and cleans up completely on dispose', async () => {
    const { ctx, liveAgents, browserFiber, tools, browserUse, systemPrompt, origin, homeDir } = await mountStack()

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

    // 2. Owner HTTP status route returns pairing URL, toggle state, and browser install views.
    const statusRes = await fetch(`${origin}${BROWSER_STATUS_PATH}`, {
      headers: { cookie: 'test-owner=1' },
    })
    expect(statusRes.status).toBe(200)
    const statusBody = await statusRes.json() as PrismBrowser.BrowserExtensionStatus
    expect(statusBody.connected).toBe(false)
    expect(statusBody.toolsEnabled).toBe(true)
    expect(statusBody.pairingUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/prism-browser\/ws\?token=[0-9a-f]{64}$/u)
    expect(statusBody.extensionPath).toBe(join(PKG_ROOT, 'extension'))
    expect(statusBody.browsers.length).toBeGreaterThanOrEqual(1)
    for (const view of statusBody.browsers) {
      expect(typeof view.id).toBe('string')
      expect(typeof view.name).toBe('string')
      expect(typeof view.installed).toBe('boolean')
      expect(view.extensionsUrl).toMatch(/^[a-z]+:\/\/extensions$/u)
      expect(view.color).toMatch(/^#[0-9A-Fa-f]{6}$/u)
    }
    expect(statusBody.browsers.some(view => view.id === 'chrome')).toBe(true)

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
    const visionAgent = await createFakeAgent(ctx, 'agent-vision', 'vision-model')
    liveAgents.set(visionAgent.id, visionAgent)
    const disconnectedResult = await runTool('call-1', 'browser_tabs', {}, visionAgent)
    expect(disconnectedResult.isError).toBe(true)
    expect(disconnectedResult.error?.info?.code).toBe('BROWSER_EXTENSION_NOT_CONNECTED')

    // 5. Connect simulated extension over REAL WebServer `/prism-browser/ws`.
    // Probe raw HTTP upgrade responses to confirm bad Host (403), bad web origin (403), and wrong token (401).
    const probeUpgrade = (wsHref: string, originHeader: string, hostOverride?: string): Promise<string> => {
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
            + `Host: ${hostOverride ?? target.host}\r\n`
            + `Origin: ${originHeader}\r\n`
            + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
          )
        })
      })
    }
    expect(await probeUpgrade(statusBody.pairingUrl!, EXT_ORIGIN, 'evil.example:3080')).toMatch(/^HTTP\/1\.1 403 Forbidden/u)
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

    // Track channel_open / channel_close / command trace to prove lazy channel opening,
    // atomic browser_type sequencing, and clean per-Agent disposal!
    const openedChannels = new Map<string, string>()
    const closedChannels: string[] = []
    const commandTrace: Array<{ epoch: string; method: string; params: Record<string, unknown> }> = []

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>
      if (msg['type'] === 'channel_open' && typeof msg['channel_epoch'] === 'string' && typeof msg['session_id'] === 'string') {
        openedChannels.set(msg['session_id'], msg['channel_epoch'])
      } else if (msg['type'] === 'command' && typeof msg['channel_epoch'] === 'string' && typeof msg['method'] === 'string') {
        const method = msg['method']
        const params = (msg['params'] ?? {}) as Record<string, unknown>
        commandTrace.push({ epoch: msg['channel_epoch'], method, params })
        const reply = (result: unknown) => {
          ws.send(JSON.stringify({ type: 'provider_result', command_id: msg['command_id'], ok: true, result }))
        }
        if (method === 'tabs.new') {
          reply({ id: '42', generation: 1, url: 'https://example.com/', title: 'Example', selected: false, windowFocused: true })
        } else if (method === 'dom.snapshot') {
          reply('<button node_id="1">Sign in</button>')
        } else if (method === 'tab.screenshot') {
          const isJpeg = params['format'] === 'jpeg' || params['format'] === undefined
          reply({
            data: isJpeg ? TINY_JPEG_BASE64 : TINY_PNG_BASE64,
            mimeType: isJpeg ? 'image/jpeg' : 'image/png',
            width: 1,
            height: 1,
          })
        } else if (method === 'tabs.finalize') {
          reply({ closed: ['42'], released: [] })
        } else {
          // Slight async delay to expose any broken interleaving in concurrent browser_type calls.
          setTimeout(() => { reply(null) }, 5)
        }
      } else if (msg['type'] === 'channel_close' && typeof msg['channel_epoch'] === 'string') {
        closedChannels.push(msg['channel_epoch'])
        ws.send(JSON.stringify({
          type: 'channel_close_ack',
          channel_epoch: msg['channel_epoch'],
          released_leases: 0,
          cleared_observations: 0,
          aborted_commands: 0,
        }))
      }
    })

    // Lazy channel opening: zero channels opened until a live Agent invokes a browser tool.
    expect(openedChannels.size).toBe(0)

    // Extension reports controlled tab count -> visible in GET /api/prism-browser/status.
    ws.send(JSON.stringify({ type: 'tabs_state', controlled_tabs: 2 }))
    await new Promise(resolve => setTimeout(resolve, 20))
    const liveStatusRes = await fetch(`${origin}${BROWSER_STATUS_PATH}`, { headers: { cookie: 'test-owner=1' } })
    const liveStatus = await liveStatusRes.json() as PrismBrowser.BrowserExtensionStatus
    expect(liveStatus.connected).toBe(true)
    expect(liveStatus.browser?.controlledTabs).toBe(2)

    // 6. Execute browser_open, browser_dom, concurrent browser_type (atomic!), and PNG + JPEG screenshots.
    const openRes = await runTool('call-2', 'browser_open', { url: 'https://example.com/' }, visionAgent)
    expect(openRes.isError).toBe(false)
    expect(openedChannels.size).toBe(1)

    const domRes = await runTool('call-3', 'browser_dom', { tab_id: '42' }, visionAgent)
    expect(domRes.isError).toBe(false)
    expect(domRes.content[0]).toEqual({ type: 'text', text: '<button node_id="1">Sign in</button>' })

    // Two concurrent browser_type calls in the same Session must NOT interleave their steps.
    commandTrace.length = 0
    await Promise.all([
      runTool('call-type-1', 'browser_type', { tab_id: '42', node_id: '1', text: 'first', submit: true }, visionAgent),
      runTool('call-type-2', 'browser_type', { tab_id: '42', node_id: '2', text: 'second', submit: true }, visionAgent),
    ])
    expect(commandTrace.map(c => c.method)).toEqual([
      'dom.click', 'cua.type', 'cua.keypress',
      'dom.click', 'cua.type', 'cua.keypress',
    ])

    // Vision model admits BOTH PNG and JPEG (default format) as durable image blocks without inline base64!
    const shotPng = await runTool('call-4a', 'browser_screenshot', { tab_id: '42', format: 'png' }, visionAgent)
    expect(shotPng.isError).toBe(false)
    expect(shotPng.content.some(b => b.type === 'image')).toBe(true)
    expect(JSON.stringify(shotPng.content)).not.toContain(TINY_PNG_BASE64)

    const shotJpeg = await runTool('call-4b', 'browser_screenshot', { tab_id: '42', format: 'jpeg' }, visionAgent)
    expect(shotJpeg.isError).toBe(false)
    expect(shotJpeg.content.some(b => b.type === 'image')).toBe(true)
    expect(JSON.stringify(shotJpeg.content)).not.toContain(TINY_JPEG_BASE64)

    // Text-only model opens its own lazy channel and receives diagnostic text instead of an image block.
    const textAgent = await createFakeAgent(ctx, 'agent-text', 'text-only-model')
    liveAgents.set(textAgent.id, textAgent)
    const shotText = await runTool('call-5', 'browser_screenshot', { tab_id: '42', format: 'png' }, textAgent)
    expect(shotText.isError).toBe(false)
    expect(shotText.content.some(b => b.type === 'image')).toBe(false)
    expect(shotText.content[0]).toMatchObject({ type: 'text' })
    expect((shotText.content[0] as { text: string }).text).toContain('does not declare image input')
    expect(openedChannels.size).toBe(2)

    // Disposing one Agent closes ONLY its channel and leaves the other live Agent's channel intact.
    const textEpoch = openedChannels.get(textAgent.session.id)!
    const visionEpoch = openedChannels.get(visionAgent.session.id)!
    expect(textEpoch).not.toBe(visionEpoch)
    await textAgent.ctx.fiber.dispose()
    expect(closedChannels).toContain(textEpoch)
    expect(closedChannels).not.toContain(visionEpoch)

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

    // 7b. Toggle route disables the tool surface, persists prefs, and re-enables it.
    const toggle = async (enabled: boolean): Promise<PrismBrowser.BrowserExtensionStatus> => {
      const response = await fetch(`${origin}${BROWSER_TOGGLE_PATH}`, {
        method: 'POST',
        headers: { cookie: 'test-owner=1', 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      expect(response.status).toBe(200)
      return await response.json() as PrismBrowser.BrowserExtensionStatus
    }

    const offBody = await toggle(false)
    expect(offBody.toolsEnabled).toBe(false)
    expect(tools.schemas().filter(s => s.name.startsWith('browser_'))).toHaveLength(0)
    expect(renderPrompt(await systemPrompt.assemble({}))).not.toContain('Prism Browser tools')
    const persisted = JSON.parse(await readFile(join(homeDir, 'prefs.json'), 'utf8')) as { enabled: boolean }
    expect(persisted.enabled).toBe(false)

    const onBody = await toggle(true)
    expect(onBody.toolsEnabled).toBe(true)
    expect(tools.schemas().filter(s => s.name.startsWith('browser_'))).toHaveLength(11)
    expect(renderPrompt(await systemPrompt.assemble({}))).toContain('Prism Browser tools')
    expect((JSON.parse(await readFile(join(homeDir, 'prefs.json'), 'utf8')) as { enabled: boolean }).enabled).toBe(true)

    // Malformed toggle body fails loud with 400 and keeps the current state.
    const badToggle = await fetch(`${origin}${BROWSER_TOGGLE_PATH}`, {
      method: 'POST',
      headers: { cookie: 'test-owner=1', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: 'yes' }),
    })
    expect(badToggle.status).toBe(400)
    expect(tools.schemas().filter(s => s.name.startsWith('browser_'))).toHaveLength(11)

    // Unknown browser id answers ok:false without launching anything.
    const openUnknown = await fetch(`${origin}${BROWSER_OPEN_PAGE_PATH}`, {
      method: 'POST',
      headers: { cookie: 'test-owner=1', 'content-type': 'application/json' },
      body: JSON.stringify({ browser: 'netscape-navigator' }),
    })
    expect(openUnknown.status).toBe(200)
    const openUnknownBody = await openUnknown.json() as { ok: boolean; error?: string }
    expect(openUnknownBody.ok).toBe(false)
    expect(openUnknownBody.error).toContain('not installed')

    // 7c. Quick-connect pairing code: issue → code-socket admitted → pairing_issued
    // carries the durable URL → reconnect with the full token works. A wrong code
    // is rejected 401, and the icon route answers for installed catalog browsers.
    const codeRes = await fetch(`${origin}${BROWSER_PAIRING_CODE_PATH}`, {
      method: 'POST',
      headers: { cookie: 'test-owner=1' },
    })
    expect(codeRes.status).toBe(200)
    const codeBody = await codeRes.json() as PrismBrowser.PairingCodeView
    expect(codeBody.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u)
    expect(codeBody.remainingUses).toBeGreaterThan(0)

    const codeWs = new WebSocket(`${origin.replace(/^http/u, 'ws')}${BROWSER_WS_PATH.replace('/prism-browser/ws', '')}/prism-browser/ws?code=${encodeURIComponent(codeBody.code.replace('-', ''))}`, { headers: { Origin: EXT_ORIGIN } })
    cleanups.push(async () => { if (codeWs.readyState === WebSocket.OPEN) codeWs.terminate() })
    await new Promise<void>((resolve, reject) => {
      codeWs.once('open', () => {
        codeWs.send(JSON.stringify({
          type: 'provider_hello',
          protocol: BROWSER_PROTOCOL_VERSION,
          extension_id: EXT_ID,
          extension_version: '0.1.0',
          browser_family: 'chrome',
          browser_name: 'Google Chrome',
        }))
        resolve()
      })
      codeWs.once('error', reject)
    })
    const issued = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('pairing_issued never arrived')) }, 5_000)
      codeWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>
        if (msg['type'] === 'pairing_issued') {
          clearTimeout(timer)
          resolve(msg)
        }
      })
    })
    expect(typeof issued['pairing_url']).toBe('string')
    expect(issued['pairing_url']).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/prism-browser\/ws\?token=[0-9a-f]{64}$/u)
    codeWs.close(1000, 'paired')
    await new Promise(resolve => setTimeout(resolve, 50))

    // The durable URL from pairing_issued reconnects with the full token.
    const tokenWs = new WebSocket(issued['pairing_url'] as string, { headers: { Origin: EXT_ORIGIN } })
    cleanups.push(async () => { if (tokenWs.readyState === WebSocket.OPEN) tokenWs.terminate() })
    await new Promise<void>((resolve, reject) => {
      tokenWs.once('open', resolve)
      tokenWs.once('error', reject)
    })
    tokenWs.close(1000, 'done')

    // A wrong code is rejected even without a token. The upstream deny response
    // uses LF line endings, so assert over a raw TCP probe (the ws client's
    // HTTP parser would reject the non-CRLF response before our assertion).
    expect(await probeUpgrade(
      `${origin.replace(/^http/u, 'ws')}/prism-browser/ws?code=YYYY-YYYY`,
      EXT_ORIGIN,
    )).toMatch(/^HTTP\/1\.1 401 Unauthorized/u)

    // Icon route: 404 for unknown ids, and PNG bytes when the platform exposes an icon.
    const rawGet = (href: string): Promise<{ status: number | undefined; contentType: string | undefined; body: Buffer }> =>
      new Promise((resolve, reject) => {
        const request = httpGet(href, (response: IncomingMessage) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
          response.on('end', () => {
            resolve({
              status: response.statusCode,
              contentType: response.headers['content-type'],
              body: Buffer.concat(chunks),
            })
          })
        })
        request.once('error', reject)
      })
    expect((await rawGet(`${origin}${BROWSER_ICON_PATH}?browser=netscape`)).status).toBe(404)
    const chromiumIcon = await rawGet(`${origin}${BROWSER_ICON_PATH}?browser=chromium`)
    if (process.platform === 'darwin') {
      expect(chromiumIcon.status).toBe(200)
      expect(chromiumIcon.contentType).toBe('image/png')
      expect(chromiumIcon.body.subarray(0, 4).toString('latin1')).toBe('\x89PNG')
    } else {
      expect(chromiumIcon.status).toBe(404)
    }

    // 8. Disposing the plugin fiber removes ALL tools, guidance, browserUse, service, HTTP routes, and WS upgrade.
    await browserFiber.dispose()
    expect(tools.schemas().filter(s => s.name.startsWith('browser_'))).toHaveLength(0)
    expect(browserUse.providerName).toBeUndefined()
    expect(ctx.get('prismBrowser')).toBeUndefined()
    const afterPrompt = renderPrompt(await systemPrompt.assemble({}))
    expect(afterPrompt).not.toContain('Prism Browser tools')
    for (const path of [BROWSER_STATUS_PATH, BROWSER_TOGGLE_PATH, BROWSER_OPEN_PAGE_PATH, BROWSER_OPEN_FOLDER_PATH, BROWSER_PAIRING_CODE_PATH]) {
      void path
      expect((await fetch(`${origin}${path}`, { method: 'POST', headers: { cookie: 'test-owner=1' } })).status).toBe(404)
    }
    // Upgrade route was removed: dialing `/prism-browser/ws` closes without 101 Switching Protocols.
    const afterUpgrade = await probeUpgrade(rotatedBody.pairingUrl!, EXT_ORIGIN)
    expect(afterUpgrade).not.toMatch(/^HTTP\/1\.1 101/u)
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

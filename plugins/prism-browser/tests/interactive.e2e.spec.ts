/**
 * Live-Chromium interactive E2E for `@prism/prism-browser`.
 *
 * Launches a real headless Chromium with the packaged extension loaded, pairs it
 * through the extension popup over CDP, then drives the full tool loop —
 * open tab, DOM snapshot, trusted CDP click, text insertion, Enter, JPEG
 * screenshot admission, navigation invalidation, and finalize — against a local
 * test page served by the same Prism WebServer the extension connects to.
 *
 * Opt-in (spawns a real browser):
 *   PRISM_BROWSER_E2E=1 node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/interactive.e2e.spec.ts
 * Override the browser binary with PRISM_BROWSER_CHROMIUM.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, type TestContext } from 'vitest'
import { WebSocket } from 'ws'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LocalAttachmentStore } from '@deepseek-ai/dsh-attachment-local'
import BrowserUseRegistry from '@deepseek-ai/dsh-browser-use'
import * as ClientConnection from '@deepseek-ai/dsh-client-connection'
import { WebServer } from '@deepseek-ai/dsh-host-webserver'
import { LlmAdapter, LlmRuntime, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { renderPrompt, SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as PrismBrowser from '../src/index.ts'

const RUN_E2E = process.env['PRISM_BROWSER_E2E'] === '1'
const CHROMIUM = process.env['PRISM_BROWSER_CHROMIUM']
  ?? '/Applications/Chromium.app/Contents/MacOS/Chromium'

const E2E_PAGE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Prism E2E</title></head>
<body>
<h1>Prism Browser E2E</h1>
<input id="box" type="search" placeholder="Type here">
<button id="go">E2E toggle</button>
<script>
let n = 0;
document.getElementById('go').addEventListener('click', () => {
  n += 1;
  document.getElementById('go').textContent = 'clicked ' + n + ' times';
});
document.getElementById('box').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') e.target.placeholder = 'submitted: ' + e.target.value;
});
</script>
</body></html>`

interface CdpTarget {
  readonly id: string
  readonly type: string
  readonly url: string
  readonly webSocketDebuggerUrl?: string
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server: Server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new Error('no port'))
        return
      }
      const port = address.port
      server.close(() => { resolve(port) })
    })
  })
}

async function poll<T>(deadlineMs: number, attempt: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + deadlineMs
  for (;;) {
    const value = await attempt()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`poll timed out after ${String(deadlineMs)}ms`)
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

async function cdpTargets(port: number): Promise<CdpTarget[]> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  return await response.json() as CdpTarget[]
}

function cdpEvaluate<T>(wsUrl: string, expression: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      ws.terminate()
      reject(new Error('CDP evaluate timed out'))
    }, 20_000)
    ws.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    ws.on('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    })
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as {
        id: number
        result?: { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }
      }
      if (msg.id !== 1) return
      clearTimeout(timer)
      ws.close()
      const details = msg.result?.exceptionDetails
      if (details !== undefined) {
        reject(new Error(`page evaluate failed: ${details.text ?? ''} ${details.exception?.description ?? ''}`))
        return
      }
      resolve(msg.result?.result?.value as T)
    })
  })
}

function snapshotOf(result: ToolExecutionResult): string {
  if (result.isError) throw new Error(`tool failed: ${JSON.stringify(result.error)}`)
  const value = result.value as { snapshot?: unknown }
  if (typeof value?.snapshot !== 'string') throw new Error('missing snapshot in result value')
  return value.snapshot
}

function nodeIdFor(snapshot: string, marker: string): string {
  const line = snapshot.split('\n').find(candidate => candidate.includes(marker))
  if (line === undefined) throw new Error(`no snapshot line containing ${JSON.stringify(marker)}\n${snapshot}`)
  const match = /node_id="(\d+)"/u.exec(line)
  if (match === null) throw new Error(`no node_id on snapshot line for ${marker}: ${line}`)
  return match[1]!
}

/** Tolerant recursive removal: Chromium can flush profile writes for a moment after exit. */
async function rmAsyncWrapper(path: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true })
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOTEMPTY' && code !== 'EBUSY') throw error
      await new Promise(resolve => setTimeout(resolve, 1_000))
    }
  }
  await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }).catch((error: unknown) => {
    void error // Best-effort temp profile cleanup in the OS temp directory.
  })
}

describe('@prism/prism-browser live Chromium interaction', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  it('pairs the packaged extension and drives real page interaction end to end', { timeout: 240_000 }, async (test: TestContext): Promise<void> => {
    if (!RUN_E2E || !existsSync(CHROMIUM)) {
      test.skip()
      return
    }

    // ── Mount the real plugin stack on a loopback port ──
    const home = await mkdtemp(join(tmpdir(), 'prism-browser-e2e-home-'))
    const ctx = new Context()
    const liveAgents = new Map<SessionId, Agent>()
    ctx.provide('agents', {
      get: (id: SessionId) => liveAgents.get(id),
    } as Context['agents'])

    await ctx.plugin(LlmRuntime)
    class TestLlmAdapter extends LlmAdapter {
      async *stream(): AsyncIterable<never> {}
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
    await ctx.plugin(LocalAttachmentStore, { dshHome: home })
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(ClientConnection, { trustedHosts: [] })

    const connection = ctx.get('connection')!
    const webServer = ctx.get('webServer')!
    const tools = ctx.get('tools')!
    const systemPrompt = ctx.get('systemPrompt')!
    const ownerPeer = connection.createPeer({ principal: { kind: 'owner' } })
    ctx.get('connection.authentication')!.register({
      authenticate(request) {
        const headers = request.headers
        const cookie = headers instanceof Headers ? headers.get('cookie') : headers['cookie']
        return cookie === 'test-owner=1' ? ownerPeer : undefined
      },
    })

    const pageDisposer = webServer.register({
      kind: 'exact',
      path: '/e2e-page',
      auth: 'anonymous',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(E2E_PAGE_HTML)
      },
    })
    cleanups.push(async () => { pageDisposer() })

    const pluginFiber = ctx.plugin(PrismBrowser, {
      tokenFile: join(home, 'prism-browser', 'token'),
      leaseTtlMs: 30_000,
      commandTimeoutMs: 30_000,
    })
    await pluginFiber.await()
    cleanups.push(async () => {
      await ctx.fiber.dispose()
      await rmAsyncWrapper(home)
    })

    const origin = webServer.getOrigin()
    const status = ctx.get('prismBrowser')!.status()
    expect(status.pairingUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/prism-browser\/ws\?token=[0-9a-f]{64}$/u)
    expect(status.extensionPath).toBe(join(process.cwd(), 'extension'))

    // ── Launch headless Chromium with the packaged extension ──
    const profileDir = await mkdtemp(join(tmpdir(), 'prism-browser-e2e-profile-'))
    const debugPort = await freePort()
    let chromium: ChildProcess | undefined
    // cleanups run in reverse push order, so pushing the directory removal before
    // the process kill makes Chromium exit first and the profile delete last.
    cleanups.push(async () => {
      await rmAsyncWrapper(profileDir)
    })
    cleanups.push(async () => {
      if (chromium === undefined || chromium.exitCode !== null) return
      chromium.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const force = setTimeout(() => {
          chromium?.kill('SIGKILL')
          resolve()
        }, 5_000)
        chromium?.once('exit', () => {
          clearTimeout(force)
          resolve()
        })
      })
    })

    chromium = spawn(CHROMIUM, [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-proxy-server',
      '--disable-gpu',
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      `--remote-debugging-port=${String(debugPort)}`,
      `--user-data-dir=${profileDir}`,
      `--load-extension=${status.extensionPath}`,
      'about:blank',
    ], { stdio: 'ignore' })

    await poll(30_000, async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${String(debugPort)}/json/version`)
        return response.ok ? true : undefined
      } catch (error) {
        void error // Chromium endpoint not listening yet.
        return undefined
      }
    })

    // ── Discover the extension id from its service worker target ──
    const extensionId = await poll(30_000, async () => {
      for (const target of await cdpTargets(debugPort)) {
        const match = /^chrome-extension:\/\/([a-p]{32})\//u.exec(target.url)
        if (match !== null) return match[1]!
      }
      return undefined
    })

    // ── Pair through the real extension popup page over CDP ──
    const popupHref = `chrome-extension://${extensionId}/popup.html`
    let popupTarget: CdpTarget | undefined
    for (const method of ['PUT', 'GET'] as const) {
      const response = await fetch(`http://127.0.0.1:${String(debugPort)}/json/new?${encodeURIComponent(popupHref)}`, { method })
      if (response.ok) {
        popupTarget = await response.json() as CdpTarget
        break
      }
    }
    expect(popupTarget?.webSocketDebuggerUrl, 'popup target opened').toBeDefined()

    // Pair through the same `popup_save_pairing` message the popup form submits,
    // avoiding the popup module-script load race on a synthetic button click.
    const pairOutcome = await cdpEvaluate<string>(popupTarget!.webSocketDebuggerUrl!, `
      new Promise((resolve) => {
        const start = Date.now();
        const trySend = () => {
          if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            if (Date.now() - start > 5000) { resolve('{"ok":false,"error":"no-chrome-api"}'); return; }
            setTimeout(trySend, 100);
            return;
          }
          const input = document.getElementById('pairing-url');
          if (input) input.value = ${JSON.stringify(status.pairingUrl!)};
          chrome.runtime.sendMessage(
            { type: 'popup_save_pairing', pairingUrl: ${JSON.stringify(status.pairingUrl!)} },
          ).then((res) => {
            resolve(JSON.stringify({
              ok: res.ok === true,
              error: res.error ?? null,
              label: document.getElementById('status-label')?.textContent ?? 'no-status',
            }));
          }, (cause) => {
            resolve(JSON.stringify({ ok: false, error: String(cause) }));
          });
        };
        trySend();
      })
    `)
    const pairResult = JSON.parse(pairOutcome) as { ok: boolean; error: string | null; label: string }
    expect(pairResult.error, 'popup save pairing error').toBeNull()
    expect(pairResult.ok, 'popup save pairing accepted').toBe(true)

    // ── The host bridge must now see the live extension ──
    await poll(20_000, async () => {
      return ctx.get('prismBrowser')!.status().connected ? true : undefined
    })
    const liveStatus = ctx.get('prismBrowser')!.status()
    expect(liveStatus.browser?.controlledTabs).toBe(0)
    expect((liveStatus.browser?.browserName ?? '').length).toBeGreaterThan(0)

    // ── Drive the full tool loop against the real browser ──
    let agentCtx!: Context
    const agentFiber = ctx.plugin({
      name: 'e2e-agent',
      apply(inner: Context) { agentCtx = inner },
    })
    await agentFiber.await()
    const agent = {
      id: brandString<SessionId>('e2e-agent'),
      ctx: agentCtx,
      options: { provider: 'test-provider', model: 'vision-model' },
      session: {
        id: brandString<SessionId>('session-e2e'),
        requestHeader: () => ({ config: { provider: 'test-provider', model: 'vision-model' } }),
      },
    } as Agent
    liveAgents.set(agent.id, agent)

    const runTool = async (callId: string, name: string, args: Record<string, unknown>): Promise<ToolExecutionResult> => {
      const batch = await tools.execute({
        calls: [{ type: 'tool-call', id: brandString<ToolCallId>(callId), name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        agent,
      })
      return batch.results[0]!.result
    }

    // 1. Open a tab on the local test page and read the DOM.
    const opened = await runTool('e2e-open', 'browser_open', { url: `${origin}/e2e-page` })
    expect(opened.isError).toBe(false)
    const tabRecord = opened.value as { tab: { id: string; url: string; title: string } }
    const tabId = tabRecord.tab.id
    expect(tabRecord.tab.url).toBe(`${origin}/e2e-page`)

    const dom1 = await runTool('e2e-dom1', 'browser_dom', { tab_id: tabId })
    const snap1 = snapshotOf(dom1)
    expect(snap1).toContain('E2E toggle')
    expect(snap1).toContain('Type here')
    const buttonNodeId = nodeIdFor(snap1, 'E2E toggle')
    const inputNodeId = nodeIdFor(snap1, 'Type here')

    // 2. Trusted CDP click through the extension mutates the real page.
    const clicked = await runTool('e2e-click', 'browser_click', { tab_id: tabId, node_id: buttonNodeId })
    expect(clicked.isError).toBe(false)
    const dom2 = snapshotOf(await runTool('e2e-dom2', 'browser_dom', { tab_id: tabId }))
    expect(dom2).toContain('clicked 1 times')

    // 3. Text insertion into the focused element.
    const typed = await runTool('e2e-type', 'browser_type', { tab_id: tabId, node_id: inputNodeId, text: 'hello prism' })
    expect(typed.isError).toBe(false)
    const dom3 = snapshotOf(await runTool('e2e-dom3', 'browser_dom', { tab_id: tabId }))
    expect(dom3).toContain('value="hello prism"')

    // 4. Enter keypress reaches the page's keydown handler.
    const pressed = await runTool('e2e-key', 'browser_keypress', { tab_id: tabId, keys: 'Enter' })
    expect(pressed.isError).toBe(false)
    const dom4 = snapshotOf(await runTool('e2e-dom4', 'browser_dom', { tab_id: tabId }))
    expect(dom4).toContain('placeholder="submitted: hello prism"')

    // 5. Screenshot is admitted as a durable image block on the vision route.
    const shot = await runTool('e2e-shot', 'browser_screenshot', { tab_id: tabId, format: 'jpeg' })
    expect(shot.isError).toBe(false)
    expect((shot.value as { admitted?: boolean }).admitted).toBe(true)
    expect(shot.content.some(block => block.type === 'image')).toBe(true)

    // 6. Navigation invalidates cached node ids.
    const reloaded = await runTool('e2e-nav', 'browser_navigate', { tab_id: tabId, action: 'reload' })
    expect(reloaded.isError).toBe(false)
    const stale = await runTool('e2e-stale', 'browser_click', { tab_id: tabId, node_id: buttonNodeId })
    expect(stale.isError).toBe(true)
    expect(JSON.stringify(stale.error)).toContain('stale_tab')
    const dom5 = snapshotOf(await runTool('e2e-dom5', 'browser_dom', { tab_id: tabId }))
    expect(dom5).toContain('E2E toggle')

    // 7. Controlled tab count is visible in the owner status route.
    expect(ctx.get('prismBrowser')!.status().browser?.controlledTabs).toBe(1)

    // 8. Finalize closes the agent-created tab and releases everything.
    const finalized = await runTool('e2e-fin', 'browser_close', { tab_id: tabId, finalize: true })
    expect(finalized.isError).toBe(false)
    expect((finalized.value as { closed: string[] }).closed).toContain(tabId)
    expect(ctx.get('prismBrowser')!.status().browser?.controlledTabs).toBe(0)
    await poll(10_000, async () => {
      const targets = await cdpTargets(debugPort)
      return targets.some(target => target.url === `${origin}/e2e-page`) ? undefined : true
    })

    // The tool guidance stays registered for real Sessions.
    expect(renderPrompt(await systemPrompt.assemble({}))).toContain('Prism Browser tools')

    await agentFiber.dispose()
    expect(ctx.get('prismBrowser')!.status().connected).toBe(true)
  })
})

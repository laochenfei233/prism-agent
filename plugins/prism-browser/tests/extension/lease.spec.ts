import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureFrameDom, isSensitiveInput } from '../../src/extension/dom-cua.ts'
import { LeaseManager } from '../../src/extension/lease-manager.ts'
import { validatePairingUrl } from '../../src/extension/pairing.ts'

interface FakeTab {
  id: number
  windowId: number
  url: string
  title: string
  active: boolean
  status: string
  lastAccessed: number
  groupId?: number
}

function installMockChrome() {
  const tabs = new Map<number, FakeTab>([
    [10, { id: 10, windowId: 1, url: 'https://mail.example.com/inbox?secret=123', title: 'Inbox', active: true, status: 'complete', lastAccessed: 200 }],
    [11, { id: 11, windowId: 1, url: 'chrome://settings', title: 'Settings', active: false, status: 'complete', lastAccessed: 300 }],
    [12, { id: 12, windowId: 1, url: 'https://docs.example.com/guide', title: 'Docs', active: false, status: 'complete', lastAccessed: 150 }],
  ])
  const sessionStore: Record<string, unknown> = {}
  const localStore: Record<string, unknown> = {}
  const attached = new Set<number>()
  const grouped = new Map<number, number>()
  const ungrouped: number[] = []
  const removed: number[] = []
  const cdpCalls: Array<{ tabId: number; method: string; params: Record<string, unknown> | undefined }> = []
  const scriptCalls: Array<{ tabId: number; funcName: string }> = []
  let nextTabId = 100
  let nextGroupId = 500

  const mockChrome = {
    runtime: {
      id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      lastError: undefined,
      getManifest: () => ({ version: '0.1.0', name: 'Prism Browser' }),
      sendMessage: vi.fn(async () => ({})),
      onMessage: { addListener: vi.fn() },
    },
    i18n: {
      getMessage: (k: string) => k,
      getUILanguage: () => 'en',
    },
    alarms: {
      create: vi.fn(async () => undefined),
      onAlarm: { addListener: vi.fn() },
    },
    storage: {
      local: {
        get: vi.fn(async (key?: string) => (typeof key === 'string' ? { [key]: localStore[key] } : { ...localStore })),
        set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(localStore, items) }),
        remove: vi.fn(async (key: string) => { delete localStore[key] }),
      },
      session: {
        get: vi.fn(async (key?: string) => (typeof key === 'string' ? { [key]: sessionStore[key] } : { ...sessionStore })),
        set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(sessionStore, items) }),
        remove: vi.fn(async (key: string) => { delete sessionStore[key] }),
      },
    },
    windows: {
      get: vi.fn(async (windowId: number) => ({ id: windowId, focused: true, type: 'normal' })),
      update: vi.fn(async (windowId: number) => ({ id: windowId, focused: true, type: 'normal' })),
    },
    tabs: {
      get: vi.fn(async (tabId: number) => {
        const tab = tabs.get(tabId)
        if (!tab) throw new Error('No tab')
        return { ...tab }
      }),
      query: vi.fn(async () => [...tabs.values()].filter(t => t.url.startsWith('http://') || t.url.startsWith('https://')).map(t => ({ ...t }))),
      create: vi.fn(async (opts: { url?: string; windowId?: number; active?: boolean }) => {
        const id = nextTabId++
        const tab: FakeTab = {
          id,
          windowId: opts.windowId ?? 1,
          url: opts.url ?? 'https://example.com/',
          title: 'New Tab',
          active: opts.active ?? false,
          status: 'complete',
          lastAccessed: Date.now(),
        }
        tabs.set(id, tab)
        return { ...tab }
      }),
      update: vi.fn(async (tabId: number, opts: { url?: string; active?: boolean }) => {
        const tab = tabs.get(tabId)
        if (!tab) throw new Error('No tab')
        if (opts.url !== undefined) tab.url = opts.url
        if (opts.active !== undefined) tab.active = opts.active
        return { ...tab }
      }),
      reload: vi.fn(async () => undefined),
      goBack: vi.fn(async () => undefined),
      goForward: vi.fn(async () => undefined),
      remove: vi.fn(async (tabId: number) => {
        removed.push(tabId)
        tabs.delete(tabId)
      }),
      group: vi.fn(async (opts: { tabIds: number | number[]; groupId?: number }) => {
        const id = opts.groupId ?? nextGroupId++
        const list = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds]
        for (const tabId of list) grouped.set(tabId, id)
        return id
      }),
      ungroup: vi.fn(async (tabIds: number | number[]) => {
        const list = Array.isArray(tabIds) ? tabIds : [tabIds]
        for (const tabId of list) {
          grouped.delete(tabId)
          ungrouped.push(tabId)
        }
      }),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabGroups: {
      get: vi.fn(async (groupId: number) => ({ id: groupId, windowId: 1, title: 'Prism', color: 'blue' })),
      update: vi.fn(async (groupId: number, props: { title?: string; color?: string }) => ({ id: groupId, windowId: 1, ...props })),
    },
    webNavigation: {
      getAllFrames: vi.fn(async () => [{ frameId: 0, parentFrameId: -1, url: 'https://example.com/' }]),
    },
    scripting: {
      executeScript: vi.fn(async (injection: { target: { tabId: number }; func: { name?: string }; args?: unknown[] }) => {
        const fnName = injection.func.name || 'anonymous'
        scriptCalls.push({ tabId: injection.target.tabId, funcName: fnName })
        if (fnName === 'captureFrameDom') {
          return [{
            frameId: 0,
            result: {
              items: [
                { localId: 'loc-1', line: '<button node_id="__NODE_ID__">Submit</button>' },
                { localId: 'loc-2', line: '<input node_id="__NODE_ID__" type="password" />' },
              ],
            },
          }]
        }
        if (fnName === 'resolveDomActionPoint') {
          return [{ frameId: 0, result: { ok: true, point: { x: 120, y: 80 } } }]
        }
        return [{ frameId: 0, result: { ok: true } }]
      }),
    },
    debugger: {
      attach: vi.fn(async (target: { tabId?: number }) => {
        if (target.tabId !== undefined) attached.add(target.tabId)
      }),
      detach: vi.fn(async (target: { tabId?: number }) => {
        if (target.tabId !== undefined) attached.delete(target.tabId)
      }),
      sendCommand: vi.fn(async (target: { tabId?: number }, method: string, params?: Record<string, unknown>) => {
        cdpCalls.push({ tabId: target.tabId ?? -1, method, params })
        if (method === 'Page.getLayoutMetrics') {
          return { cssVisualViewport: { clientWidth: 1280, clientHeight: 800, pageX: 0, pageY: 0 }, cssContentSize: { x: 0, y: 0, width: 1280, height: 1600 } }
        }
        if (method === 'Runtime.evaluate') return { result: { value: 2 } }
        if (method === 'Page.captureScreenshot') return { data: 'iVBORw0KGgo=' }
        return {}
      }),
      onDetach: { addListener: vi.fn() },
    },
  }

  Object.defineProperty(globalThis, 'chrome', { value: mockChrome, configurable: true, writable: true })
  return { tabs, sessionStore, attached, grouped, ungrouped, removed, cdpCalls, scriptCalls, mockChrome }
}

describe('Extension LeaseManager, DOM redaction, and pairing URL validation', () => {
  let env: ReturnType<typeof installMockChrome>
  let manager: LeaseManager

  beforeEach(() => {
    env = installMockChrome()
    manager = new LeaseManager()
  })

  afterEach(() => {
    manager.disposeTimer()
  })

  it('recovers stale journal entries on startup and strips overlays/debugger/tab-group', async () => {
    env.sessionStore['prismBrowserLeaseJournalV1'] = [
      { channelEpoch: 'stale-epoch', browserTabId: 10, kind: 'claimed' },
    ]
    await manager.initialize()
    expect(env.mockChrome.debugger.detach).toHaveBeenCalledWith({ tabId: 10 })
    expect(env.ungrouped).toContain(10)
    expect(env.sessionStore['prismBrowserLeaseJournalV1']).toEqual([])
  })

  it('exposes only HTTP(S) origins before claim, enforces stale-tab guard, and isolates sessions', async () => {
    await manager.initialize()
    expect(manager.openChannel('ch-1', 30_000, 'sess-1')).toBe(true)
    expect(manager.openChannel('ch-2', 30_000, 'sess-2')).toBe(true)

    const userTabs = await manager.execute('ch-1', 1, 'user.openTabs', {}) as Array<Record<string, unknown>>
    // chrome://settings is excluded; path/query (?secret=123) is stripped to origin only!
    expect(userTabs).toHaveLength(2)
    expect(userTabs[0]).toMatchObject({ id: '10', origin: 'https://mail.example.com', title: 'Inbox' })
    expect(userTabs[0]!['url']).toBeUndefined()

    // Claim fails on generation mismatch, title mutation, and origin mutation.
    await expect(manager.execute('ch-1', 20, 'tabs.claim', { tabId: '10', generation: 99999 }))
      .rejects.toMatchObject({ value: { code: 'claim_required' } })

    env.tabs.get(10)!.title = 'Inbox (1)'
    await expect(manager.execute('ch-1', 2, 'tabs.claim', { tabId: '10', generation: userTabs[0]!['generation'] }))
      .rejects.toMatchObject({ value: { code: 'stale_tab' } })

    env.tabs.get(10)!.title = 'Inbox'
    env.tabs.get(10)!.url = 'https://other.example.com/inbox'
    await expect(manager.execute('ch-1', 21, 'tabs.claim', { tabId: '10', generation: userTabs[0]!['generation'] }))
      .rejects.toMatchObject({ value: { code: 'stale_tab' } })

    // Re-observe and claim cleanly.
    const freshTabs = await manager.execute('ch-1', 3, 'user.openTabs', {}) as Array<Record<string, unknown>>
    const claimed = await manager.execute('ch-1', 4, 'tabs.claim', { tabId: '10', generation: freshTabs[0]!['generation'] }) as Record<string, unknown>
    expect(claimed['id']).toBe('10')
    expect(env.grouped.get(10)).toBeDefined()

    // Another session cannot operate a tab owned by ch-1.
    await expect(manager.execute('ch-2', 5, 'dom.snapshot', { tabId: '10' }))
      .rejects.toMatchObject({ value: { code: 'tab_not_owned' } })
  })

  it('rejects non-HTTP(S) URLs, invalidates DOM snapshots on navigation/mutation/failure, sends Enter CR, and revokes on canceled_by_user', async () => {
    await manager.initialize()
    manager.openChannel('ch-1', 30_000, 'sess-1')

    await expect(manager.execute('ch-1', 1, 'tabs.new', { url: 'chrome://settings' }))
      .rejects.toMatchObject({ value: { code: 'url_not_allowed' } })
    await expect(manager.execute('ch-1', 2, 'tabs.new', { url: 'file:///etc/passwd' }))
      .rejects.toMatchObject({ value: { code: 'url_not_allowed' } })

    const opened = await manager.execute('ch-1', 3, 'tabs.new', { url: 'https://example.com/' }) as { id: string }
    const tabId = Number(opened.id)

    const snapshot = await manager.execute('ch-1', 4, 'dom.snapshot', { tabId: opened.id }) as string
    expect(snapshot).toContain('node_id="1"')

    // Clicking node 1 dispatches trusted CDP mouse events and invalidates the DOM snapshot.
    await manager.execute('ch-1', 5, 'dom.click', { tabId: opened.id, node_id: '1' })
    expect(env.cdpCalls.some(c => c.tabId === tabId && c.method === 'Input.dispatchMouseEvent')).toBe(true)

    // Reusing node_id="1" without a fresh dom.snapshot fails with stale_tab.
    await expect(manager.execute('ch-1', 6, 'dom.click', { tabId: opened.id, node_id: '1' }))
      .rejects.toMatchObject({ value: { code: 'stale_tab' } })

    // handleTabUpdated (navigation completion) also invalidates cached DOM snapshot.
    await manager.execute('ch-1', 61, 'dom.snapshot', { tabId: opened.id })
    await manager.handleTabUpdated(tabId)
    await expect(manager.execute('ch-1', 62, 'dom.click', { tabId: opened.id, node_id: '1' }))
      .rejects.toMatchObject({ value: { code: 'stale_tab' } })

    // Even a failing mutating command invalidates the cached DOM snapshot in finally.
    await manager.execute('ch-1', 63, 'dom.snapshot', { tabId: opened.id })
    env.mockChrome.debugger.sendCommand.mockRejectedValueOnce(new Error('CDP error'))
    await expect(manager.execute('ch-1', 64, 'dom.click', { tabId: opened.id, node_id: '1' })).rejects.toThrow('CDP error')
    await expect(manager.execute('ch-1', 65, 'dom.click', { tabId: opened.id, node_id: '1' }))
      .rejects.toMatchObject({ value: { code: 'stale_tab' } })

    // Enter keypress emits keyDown with text '\r' (no separate char event, which would double it).
    env.cdpCalls.length = 0
    await manager.execute('ch-1', 66, 'cua.keypress', { tabId: opened.id, keys: 'Enter' })
    const enterFrames = env.cdpCalls.filter(c => c.method === 'Input.dispatchKeyEvent')
    expect(enterFrames.some(c => c.params?.['type'] === 'keyDown' && c.params?.['text'] === '\r')).toBe(true)
    expect(enterFrames.some(c => c.params?.['type'] === 'char')).toBe(false)

    // Printable key emits exactly one text-carrying keyDown and no separate char event.
    env.cdpCalls.length = 0
    await manager.execute('ch-1', 67, 'cua.keypress', { tabId: opened.id, keys: 'a' })
    const charFrames = env.cdpCalls.filter(c => c.method === 'Input.dispatchKeyEvent' && c.params?.['text'] === 'a')
    expect(charFrames).toHaveLength(1)
    expect(charFrames[0]?.params?.['type']).toBe('keyDown')

    // Non-user debugger detach preserves the lease.
    await manager.handleDebuggerDetached(tabId, 'target_closed')
    const stillOwned = await manager.execute('ch-1', 7, 'tabs.list', {}) as Array<{ id: string }>
    expect(stillOwned.map(t => t.id)).toContain(opened.id)

    // User clicking Cancel on the debugger infobar immediately revokes the lease & removes visual layers.
    env.scriptCalls.length = 0
    await manager.handleDebuggerDetached(tabId, 'canceled_by_user')
    await expect(manager.execute('ch-1', 8, 'dom.snapshot', { tabId: opened.id }))
      .rejects.toMatchObject({ value: { code: 'claim_required' } })
    expect(env.ungrouped).toContain(tabId)
    expect(env.scriptCalls.some(c => c.tabId === tabId && c.funcName === 'removePrismVisualLayer')).toBe(true)
  })

  it('notifies host on autonomous channel expiry / user release and cleans up orphaned tabs on abort', async () => {
    const closedEvents: Array<{ epoch: string; reason: string }> = []
    const tabCounts: number[] = []
    const hooked = new LeaseManager({
      onChannelClosed(epoch, reason) { closedEvents.push({ epoch, reason }) },
      onTabsChanged(count) { tabCounts.push(count) },
    })
    try {
      await hooked.initialize()
      hooked.openChannel('ch-release', 30_000, 'sess-rel')
      await hooked.execute('ch-release', 1, 'tabs.new', { url: 'https://example.com/one' })
      expect(tabCounts.at(-1)).toBe(1)

      await hooked.cleanupAll('user_released')
      expect(closedEvents).toContainEqual({ epoch: 'ch-release', reason: 'user_released' })
      expect(tabCounts.at(-1)).toBe(0)

      // Autonomous TTL expiry through reap() reports 'lease_expired' to the host hook.
      const consoleError = console.error
      console.error = () => undefined
      try {
        hooked.openChannel('ch-expire', 3_000, 'sess-expire')
        hooked.renewChannel('ch-expire', 3_000)
        await new Promise(resolve => setTimeout(resolve, 4_100))
        expect(closedEvents).toContainEqual({ epoch: 'ch-expire', reason: 'lease_expired' })
      } finally {
        console.error = consoleError
      }

      // Abort while tabs.create is pending closes the orphaned tab instead of leaking it.
      hooked.openChannel('ch-abort', 30_000, 'sess-abort')
      env.mockChrome.tabs.create.mockImplementationOnce(async () => {
        hooked.cancel('ch-abort', 2)
        const id = 999
        env.tabs.set(id, { id, windowId: 1, url: 'https://example.com/orphan', title: 'Orphan', active: false, status: 'complete', lastAccessed: Date.now() })
        return { ...env.tabs.get(id)! }
      })
      await expect(hooked.execute('ch-abort', 2, 'tabs.new', { url: 'https://example.com/orphan' })).rejects.toThrow()
      expect(env.removed).toContain(999)
    } finally {
      hooked.disposeTimer()
    }
  })

  it('redacts sensitive values inside the real captureFrameDom walker and ignores empty tabindex', () => {
    interface FakeEl {
      localName: string
      id: string
      attrs: Record<string, string>
      value: string | undefined
      type: string | undefined
      textContent: string
      children: FakeEl[]
      shadowRoot: null
      hasAttribute: (name: string) => boolean
      getAttribute: (name: string) => string | null
      matches: () => boolean
      getClientRects: () => Array<{ width: number; height: number; top: number; left: number; bottom: number; right: number }>
    }
    const mk = (tag: string, attrs: Record<string, string>, opts?: { value?: string; text?: string; children?: FakeEl[] }): FakeEl => ({
      localName: tag,
      id: attrs['id'] ?? '',
      attrs,
      value: opts?.value,
      type: attrs['type'],
      textContent: opts?.text ?? '',
      children: opts?.children ?? [],
      shadowRoot: null,
      hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attrs, name),
      getAttribute: (name: string) => attrs[name] ?? null,
      matches: () => false,
      getClientRects: () => [{ width: 100, height: 30, top: 10, left: 10, bottom: 40, right: 110 }],
    })

    const rootEl = mk('body', {}, {
      children: [
        mk('input', { type: 'password', name: 'pwd' }, { value: 'super-secret-pw' }),
        mk('input', { type: 'email', name: 'mail' }, { value: 'user@example.com' }),
        mk('input', { type: 'tel', name: 'phone' }, { value: '555-0199' }),
        mk('input', { type: 'text', autocomplete: 'one-time-code' }, { value: '123456' }),
        mk('input', { type: 'file', name: 'cert' }, { value: 'private.key' }),
        mk('input', { type: 'search', name: 'q' }, { value: 'prism docs' }),
        mk('div', { tabindex: '' }, { text: 'Not focusable empty tabindex' }),
      ],
    })

    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const prevStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
    const prevW = Object.getOwnPropertyDescriptor(globalThis, 'innerWidth')
    const prevH = Object.getOwnPropertyDescriptor(globalThis, 'innerHeight')
    Object.defineProperty(globalThis, 'document', {
      value: { documentElement: rootEl, querySelectorAll: () => [], getElementById: () => null },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'getComputedStyle', {
      value: () => ({ display: 'block', visibility: 'visible', pointerEvents: 'auto', opacity: '1' }),
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'innerWidth', { value: 1280, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'innerHeight', { value: 800, configurable: true, writable: true })

    try {
      const captured = captureFrameDom({ maxCharacters: 20_000, maxElements: 200 })
      const joined = captured.items.map(i => i.line).join('\n')
      expect(joined).not.toContain('super-secret-pw')
      expect(joined).not.toContain('user@example.com')
      expect(joined).not.toContain('555-0199')
      expect(joined).not.toContain('123456')
      expect(joined).not.toContain('private.key')
      expect(joined).toContain('value="prism docs"')
      expect(joined).not.toContain('Not focusable empty tabindex')
    } finally {
      for (const [key, desc] of [['document', prevDoc], ['getComputedStyle', prevStyle], ['innerWidth', prevW], ['innerHeight', prevH]] as const) {
        if (desc === undefined) delete (globalThis as Record<string, unknown>)[key]
        else Object.defineProperty(globalThis, key, desc)
      }
    }
  })

  it('finalizes agent-created tabs (closing unless kept) while releasing claimed user tabs intact', async () => {
    await manager.initialize()
    manager.openChannel('ch-1', 30_000, 'sess-1')

    const userTabs = await manager.execute('ch-1', 1, 'user.openTabs', {}) as Array<{ id: string; generation: number }>
    await manager.execute('ch-1', 2, 'tabs.claim', { tabId: userTabs[0]!.id, generation: userTabs[0]!.generation })
    const createdClose = await manager.execute('ch-1', 3, 'tabs.new', { url: 'https://example.com/a' }) as { id: string }
    const createdKeep = await manager.execute('ch-1', 4, 'tabs.new', { url: 'https://example.com/b' }) as { id: string }

    const summary = await manager.execute('ch-1', 5, 'tabs.finalize', { keep: [createdKeep.id] }) as { closed: string[]; released: string[] }
    expect(summary.closed).toEqual([createdClose.id])
    expect(summary.released.sort()).toEqual([userTabs[0]!.id, createdKeep.id].sort())
    expect(env.removed).toContain(Number(createdClose.id))
    expect(env.removed).not.toContain(Number(userTabs[0]!.id))
    expect(env.removed).not.toContain(Number(createdKeep.id))

    // Finalize also drops cached DOM snapshots for released tabs, so a later re-claim
    // cannot reuse stale node_id values without a fresh dom.snapshot.
    const reTabs = await manager.execute('ch-1', 51, 'user.openTabs', {}) as Array<Record<string, unknown>>
    const keptEntry = reTabs.find(t => t['id'] === createdKeep.id)!
    const reClaimed = await manager.execute('ch-1', 52, 'tabs.claim', { tabId: keptEntry['id'], generation: keptEntry['generation'] }) as Record<string, unknown>
    expect(reClaimed['id']).toBe(createdKeep.id)
    await expect(manager.execute('ch-1', 53, 'dom.click', { tabId: createdKeep.id, node_id: '1' }))
      .rejects.toMatchObject({ value: { code: 'stale_tab' } })
  })

  it('redacts sensitive input values across every sensitive pattern while preserving ordinary inputs', () => {
    expect(isSensitiveInput('input', { type: 'password' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'email' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'tel' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'file' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'text', name: 'otp_code' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'text', autocomplete: 'one-time-code' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'text', ariaLabel: '2FA verification' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'text', placeholder: 'Enter your phone number' })).toBe(true)
    expect(isSensitiveInput('input', { type: 'text', id: 'user_name' })).toBe(true)

    expect(isSensitiveInput('input', { type: 'search', name: 'q', placeholder: 'Search docs' })).toBe(false)
    expect(isSensitiveInput('textarea', { name: 'comment' })).toBe(false)
    expect(isSensitiveInput('button', { type: 'submit' })).toBe(false)
  })

  it('validates loopback pairing URLs strictly in the extension background', () => {
    expect(validatePairingUrl(`ws://127.0.0.1:3080/prism-browser/ws?token=${'a'.repeat(64)}`).ok).toBe(true)
    expect(validatePairingUrl(`wss://localhost:3443/prism-browser/ws?token=${'b'.repeat(64)}`).ok).toBe(true)

    expect(validatePairingUrl('https://127.0.0.1:3080/prism-browser/ws?token=abcdef1234567890').ok).toBe(false)
    expect(validatePairingUrl('ws://evil.example:3080/prism-browser/ws?token=abcdef1234567890').ok).toBe(false)
    expect(validatePairingUrl('ws://127.0.0.1:3080/other?token=abcdef1234567890').ok).toBe(false)
    expect(validatePairingUrl('ws://127.0.0.1:3080/prism-browser/ws').ok).toBe(false)
  })
})

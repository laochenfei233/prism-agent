/** Context gestures against built plugins, seeded Sessions, and original files. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { openSyntheticSession } from './synthetic-session.ts'
import type {} from '@deepseek-ai/dsh-session-title'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { saveFailureShot } from './support.ts'

const GIF = Buffer.from('R0lGODdhMAAgAIEAAEtu5gAAAAAAAAAAACwAAAAAMAAgAEAIQQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmQEBADs=', 'base64')
async function menuLabels(menu: Locator): Promise<string[]> {
  return menu.getByRole('menuitem').evaluateAll(items => items.map((item) => {
    const copy = item.cloneNode(true) as HTMLElement
    for (const decoration of copy.querySelectorAll('[aria-hidden="true"]')) decoration.remove()
    return copy.textContent ?? ''
  }))
}
/** The open menu card's viewport rectangle. */
function menuRect(page: Page): Promise<{ top: number; bottom: number; height: number }> {
  return page.getByRole('menu').evaluate((node) => {
    const rect = node.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, height: rect.height }
  })
}

async function fixture(title: string): Promise<string> {
  await using fixture = await openSyntheticSession('context-menus-source')
  const { session } = fixture
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Show the output.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('session/title', { title, messageSeqs: [user.seq], source: { kind: 'fallback' } })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createAssistantMessage({
    content: [{ type: 'text', text: '[First file](first.txt#L2) [Second file](second.txt) [Website](https://example.com/path?q=1#fragment) [**Bold** site](https://example.com/a_(b)?x=1)\n\n![Original](original.gif) ![Remote](https://images.example/original.gif)\n\nCONTEXT_MENU_READY' }],
    source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
  }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 0, cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }),
    ...session.snapshotEvents().map(event => JSON.stringify({ ...event, time: 1_000 + event.seq * 1_000 })), ''].join('\n')
}

describe.each(['MacIntel', 'Win32', 'Linux x86_64'])('web context menus on %s', (platform) => {
  let scaffold: WebScaffold, browser: Browser, page: Page
  let tripwire: ReturnType<typeof watchConsole>
  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      openInAppEnvironment: createLaunchEnvironmentSnapshot([{ source: 'process', values: { SSH_CONNECTION: '10.0.0.2 55000 10.0.0.9 22' } }]),
      extraOverlayPath: fileURLToPath(new URL('./context-menus.overlay.yml', import.meta.url)),
    })
    await mkdir(join(scaffold.workspaceCwd, 'folder'))
    await scaffold.ctx.workspaceRegistry.create(join(scaffold.workspaceCwd, 'folder'), 'Menu workspace')
    await writeFile(join(scaffold.workspaceCwd, 'first.txt'), 'FIRST\nSECOND\nTHIRD\n')
    await writeFile(join(scaffold.workspaceCwd, 'second.txt'), 'SECOND FILE\n')
    await writeFile(join(scaffold.workspaceCwd, 'original.gif'), GIF)
    await seedSession(scaffold, await fixture('Menu foreground'), 'context-menu-first')
    await seedSession(scaffold, await fixture('Menu background'), 'context-menu-other')
    browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: 'en-US', timezoneId: 'Asia/Shanghai' })
    await context.addInitScript((value) => { Object.defineProperty(navigator, 'platform', { value }) }, platform)
    page = await context.newPage()
    await page.setViewportSize({ width: 1291, height: 768 })
    tripwire = watchConsole(page)
    await page.route('https://images.example/original.gif', route => route.fulfill({ body: GIF, contentType: 'image/gif', headers: { 'access-control-allow-origin': '*' } }))
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(scaffold.authenticatedUrl)
    await page.locator('[data-row-key^="workspace:"]').filter({ hasText: 'Ungrouped' }).click()
    await page.locator('[data-row-key="session:context-menu-other"]').click()
    await page.locator('[data-row-key="session:context-menu-other"]').getByText('Menu background', { exact: true }).waitFor()
    await page.locator('[data-row-key="session:context-menu-first"]').click()
    await page.getByText('CONTEXT_MENU_READY', { exact: true }).waitFor()
  })
  afterAll(async () => { await browser?.close(); await scaffold?.close() })
  // A failed assertion must not leave its menu covering the next case's rows.
  afterEach(async () => { await page.keyboard.press('Escape') })

  it('shares Session entries without selecting the background Session, and dismisses at viewport edges', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-session'))
    const background = page.locator('[data-row-key="session:context-menu-other"]')
    await background.click({ button: 'right' })
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem', { name: /Copy.*[Ii][Dd]/ }).waitFor()
    const names = await menuLabels(menu)
    expect(names.slice(0, 5)).toEqual([
      'Pin session', 'Rename', 'Mark as unread', 'Fork session', 'Copy Session ID',
    ])
    expect(names).not.toContain('Open in')
    expect(names.at(-1)).toBe('Archive session')
    expect(await menu.getByRole('menuitem').evaluateAll(rows => rows.every(row => row.querySelector('svg[data-icon]')))).toBe(true)
    expect(await menu.getByRole('separator').count()).toBe(4)
    expect(await menu.getByRole('menuitem', { name: 'Archive session', exact: true }).evaluate(row =>
      getComputedStyle(row.parentElement!.parentElement!).borderTopWidth)).toBe('0px')
    const alignedSeparators = async () => {
      const bounds = await menu.evaluate((node) => {
        const row = node.querySelector<HTMLElement>('[role="menuitem"]')!
        const rect = row.getBoundingClientRect()
        const style = getComputedStyle(row)
        return {
          left: rect.left + Number.parseFloat(style.paddingLeft),
          right: rect.right - Number.parseFloat(style.paddingRight),
          lines: [...node.querySelectorAll('[role="separator"]')].map((line) => {
            const rect = line.getBoundingClientRect()
            return { left: rect.left, right: rect.right }
          }),
        }
      })
      for (const line of bounds.lines) {
        expect(line.left).toBeCloseTo(bounds.left, 1)
        expect(line.right).toBeCloseTo(bounds.right, 1)
      }
    }
    await alignedSeparators()
    await expect(names.join('\n') + '\n').toMatchFileSnapshot(join(import.meta.dirname, 'expected/context-menus/session.txt'))
    expect(names.some(name => name.includes('Rename'))).toBe(true)
    expect(await background.getAttribute('aria-selected')).toBe('false')
    await page.keyboard.press('Escape')
    await background.getByRole('button', { name: /actions/i }).click()
    await menu.getByRole('menuitem', { name: /Copy.*[Ii][Dd]/ }).waitFor()
    // The element-anchored card pins above this button in this viewport and
    // must leave the trigger's box uncovered for the toggle click below.
    const trigger = (await background.getByRole('button', { name: /actions/i }).boundingBox())!
    const card = (await menu.boundingBox())!
    expect(card.y + card.height).toBeLessThanOrEqual(trigger.y + 1)
    expect(await menuLabels(menu)).toEqual(names)
    await alignedSeparators()
    await background.getByRole('button', { name: /actions/i }).click()
    expect(await menu.count()).toBe(0)
    expect(await background.getAttribute('aria-selected')).toBe('false')
  })

  it('updates an open Session menu from another window’s shortcut preferences and still renames the captured row', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-live-shortcuts'))
    const other = await page.context().newPage()
    const key = 'dsh.keybindings.v1'
    const original = await page.evaluate(key => localStorage.getItem(key), key)
    try {
      await other.goto(scaffold.authenticatedUrl)
      await other.getByRole('button', { name: 'Search sessions', exact: true }).waitFor()
      const background = page.locator('[data-row-key="session:context-menu-other"]')
      await background.click({ button: 'right' })
      const item = page.getByRole('menuitem', { name: 'Rename', exact: true })
      await item.waitFor()
      const popup = await page.getByRole('menu').elementHandle()
      const initial = await item.getAttribute('aria-keyshortcuts')
      await other.evaluate((key) => {
        localStorage.setItem(key, JSON.stringify({ schemaVersion: 2, profiles: {
          'web:macos': { 'session.rename': { code: 'Comma', modifiers: ['primary', 'shift'] } },
          'web:windows': { 'session.rename': { code: 'Comma', modifiers: ['primary', 'shift'] } },
          'web:linux': { 'session.rename': { code: 'Comma', modifiers: ['primary', 'shift'] } },
        } }))
      }, key)
      await expect.poll(() => item.getAttribute('aria-keyshortcuts')).toBe(platform === 'MacIntel' ? 'Shift+Meta+,' : 'Control+Shift+,')
      expect(await item.getAttribute('aria-keyshortcuts')).not.toBe(initial)
      expect(await popup!.evaluate(element => element.isConnected)).toBe(true)
      expect(await background.getAttribute('aria-selected')).toBe('false')
      await item.click()
      const rename = page.getByRole('dialog', { name: 'Rename session', exact: true })
      expect(await rename.getByLabel('Session name').inputValue()).toBe('Menu background')
      await rename.getByRole('button', { name: 'Cancel', exact: true }).click()
      expect(await background.getAttribute('aria-selected')).toBe('false')
      await background.click({ button: 'right' })
      await item.waitFor()
      await other.evaluate((key) => {
        localStorage.setItem(key, JSON.stringify({ schemaVersion: 2, profiles: {
          'web:macos': { 'session.rename': null }, 'web:windows': { 'session.rename': null }, 'web:linux': { 'session.rename': null },
        } }))
      }, key)
      await expect.poll(() => item.getAttribute('aria-keyshortcuts')).toBeNull()
      await other.evaluate(({ key, original }) => {
        if (original === null) localStorage.removeItem(key)
        else localStorage.setItem(key, original)
      }, { key, original })
      await expect.poll(() => item.getAttribute('aria-keyshortcuts')).toBe(initial)
      await page.keyboard.press('Escape')
    } finally {
      const cancel = page.getByRole('dialog', { name: 'Rename session', exact: true }).getByRole('button', { name: 'Cancel', exact: true })
      if (await cancel.isVisible()) await cancel.click()
      await page.keyboard.press('Escape')
      await other.evaluate(({ key, original }) => {
        if (original === null) localStorage.removeItem(key)
        else localStorage.setItem(key, original)
      }, { key, original })
      await other.close()
    }
  })

  it('shares Workspace menus and keeps folder gestures independent from expansion', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-workspace'))
    const workspace = page.locator('[data-row-key^="workspace:"]').filter({ hasText: 'Menu workspace' })
    const expanded = await workspace.getAttribute('aria-expanded')
    const menu = page.getByRole('menu')
    const projectNames = [
      'New session', 'Move to top', 'Move to bottom', 'Reveal in file manager', 'Rename', 'Delete workspace', 'Export project',
    ]
    // Each secondary press pins the card to its own pointer: one press at the
    // row's center, then one near its lower left corner.
    const box = (await workspace.boundingBox())!
    const presses = [
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      { x: box.x + 24, y: box.y + box.height - 8 },
    ]
    for (const pointer of presses) {
      await page.mouse.click(pointer.x, pointer.y, { button: 'right' })
      await menu.getByRole('menuitem', { name: 'Rename', exact: true }).waitFor()
      expect(await menuLabels(menu)).toEqual(projectNames)
      expect(await menu.locator('svg[data-icon]').count()).toBe(7)
      const card = (await menu.boundingBox())!
      expect(card.x).toBeCloseTo(pointer.x, 0)
      expect(card.y).toBeCloseTo(pointer.y + 4, 0)
      expect(await workspace.getAttribute('aria-expanded')).toBe(expanded)
      await page.keyboard.press('Escape')
      await expect.poll(() => menu.count()).toBe(0)
    }
    // The ellipsis keeps the shared registry menu instead of the project surface.
    await workspace.getByRole('button', { name: /actions/i }).click()
    await menu.getByRole('menuitem', { name: 'Rename', exact: true }).waitFor()
    expect(await menuLabels(menu)).toEqual(['Rename', 'Show in folder', 'Archive all sessions', 'Delete workspace'])
    expect(await menu.locator('svg[data-icon]').count()).toBe(4)
    await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    await page.getByRole('dialog').waitFor()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await workspace.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Delete workspace', exact: true }).click()
    await page.getByRole('dialog', { name: 'Delete workspace', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.locator('[data-sidebar-right-expand]').click()
    await page.locator('[data-sidebar-right-guide-entry="files"]').click()
    await page.locator('[data-files-state="tree"]').waitFor()
    const folder = page.locator('[data-files-entry="directory"]').filter({ hasText: 'folder' }).getByRole('button').first()
    await folder.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Copy folder path', exact: true }).waitFor()
    expect(await menuLabels(menu)).toEqual(['Show in folder', 'Copy folder path'])
    expect(await folder.getAttribute('aria-expanded')).toBe('false')
    await menu.getByRole('menuitem', { name: 'Copy folder path', exact: true }).click()
    // The tree joins child segments with forward slashes on every host, so the
    // copied value keeps that client path vocabulary instead of path.join's.
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${scaffold.workspaceCwd}/folder`)
    await page.getByText('Copied', { exact: true }).waitFor()
    await expect(projectNames.join('\n') + '\n').toMatchFileSnapshot(join(import.meta.dirname, 'expected/context-menus/workspace.txt'))
  })

  it('prepares complete menus, anchors above the frame inset, and treats repeated gestures as separate occurrences', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-gestures'))
    const file = page.getByRole('button', { name: 'First file', exact: true })
    await file.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Copy file path', exact: true }).waitFor()
    await page.keyboard.press('End')
    expect(await page.getByRole('menuitem', { name: 'Save as…', exact: true }).count()).toBe(0)
    expect(await page.getByRole('menuitem', { name: 'Add to chat', exact: true }).evaluate(element => element === document.activeElement)).toBe(true)
    await page.keyboard.press('ArrowUp')
    expect(await page.getByRole('menuitem', { name: 'Download', exact: true }).evaluate(element => element === document.activeElement)).toBe(true)
    await page.keyboard.press('ArrowUp')
    expect(await page.getByRole('menuitem', { name: 'Copy file path', exact: true }).evaluate(element => element === document.activeElement)).toBe(true)
    await page.keyboard.press('Enter')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(join(scaffold.workspaceCwd, 'first.txt'))
    expect(await file.evaluate(element => element === document.activeElement)).toBe(true)
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--dsh-frame-overlay-top', '100px')
      const frames: number[] = []
      const observer = new MutationObserver(() => {
        for (const menu of document.querySelectorAll('[role="menu"]')) frames.push(menu.querySelectorAll('[role="menuitem"]').length)
      })
      observer.observe(document.body, { subtree: true, childList: true })
      Object.assign(window, { menuObservation: { frames, observer } })
    })
    const header = page.locator('[data-session-title]').first()
    const target = await header.count() > 0 ? header : page.getByText('Menu foreground', { exact: true }).last()
    const box = (await target.boundingBox())!
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.getByRole('menuitem', { name: /Copy.*[Ii][Dd]/ }).waitFor()
    expect((await page.getByRole('menu').boundingBox())!.y).toBeLessThan(100)
    await page.mouse.click(point.x + 1, point.y, { button: 'right' })
    expect(await page.getByRole('menu').count()).toBe(0)
    await file.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy file path', exact: true }).waitFor()
    const previous = await page.getByRole('menu').elementHandle()
    await page.getByRole('link', { name: 'Website', exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy link address', exact: true }).waitFor()
    expect(await previous!.evaluate(element => element.isConnected)).toBe(false)
    await page.keyboard.press('Escape')
    const counts = await page.evaluate(() => {
      const observed = (window as Window & { menuObservation?: { frames: number[]; observer: MutationObserver } }).menuObservation
      if (observed === undefined) throw new Error('Menu observer not installed')
      observed.observer.disconnect()
      document.documentElement.style.removeProperty('--dsh-frame-overlay-top')
      return observed.frames
    })
    expect(counts.length).toBeGreaterThan(0)
    expect(counts.every(count => count > 0)).toBe(true)
  })

  it('preserves file line navigation, URL text, image format, and existing tab close actions', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-content'))
    const file = page.getByRole('button', { name: 'First file', exact: true })
    await file.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Download', exact: true }).waitFor()
    expect(await page.getByRole('menuitem', { name: 'Save as…', exact: true }).count()).toBe(0)
    const fileDownloadPromise = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: 'Download', exact: true }).click()
    const fileDownload = await fileDownloadPromise
    expect(fileDownload.suggestedFilename()).toBe('first.txt')
    expect(await readFile(await fileDownload.path(), 'utf8')).toBe('FIRST\nSECOND\nTHIRD\n')
    const started = page.getByRole('alert').filter({ hasText: 'Download started' })
    await started.waitFor()
    expect(await started.getByRole('button', { name: /Show in/ }).count()).toBe(0)
    await file.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Open in sidebar', exact: true }).click()
    await page.locator('[data-document-preview]').getByText('SECOND', { exact: true }).waitFor()
    // The same link moves that tab into a floating panel and back, delivering its line each time.
    const floating = page.locator('[data-sidebar-right-session]:not([hidden]) [data-dockkit-float]')
    const dockedFirst = page.locator('[data-rightbar-col] [data-dockkit-pane] [data-dockkit-tab]', { hasText: 'first.txt' })
    await file.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Open in floating panel', exact: true }).click()
    await expect.poll(() => floating.count()).toBe(1)
    await floating.locator('[data-textpreview-target="2"]', { hasText: 'SECOND' }).waitFor()
    await expect.poll(() => dockedFirst.count()).toBe(0)
    // The new panel covers the link, so the keyboard raises its menu.
    await file.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Open in floating panel', exact: true }).click()
    await floating.locator('[data-textpreview-target="2"]').waitFor()
    expect(await floating.count()).toBe(1)
    await file.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Open in sidebar', exact: true }).click()
    await expect.poll(() => floating.count()).toBe(0)
    await expect.poll(() => dockedFirst.count()).toBe(1)
    await page.locator('[data-rightbar-col] [data-textpreview-target="2"]').waitFor()
    await page.getByRole('link', { name: 'Website', exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy link address', exact: true }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://example.com/path?q=1#fragment')
    await page.getByRole('img', { name: 'Original', exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Download', exact: true }).waitFor()
    await expect((await menuLabels(page.getByRole('menu'))).join('\n') + '\n')
      .toMatchFileSnapshot(join(import.meta.dirname, 'expected/context-menus/image.txt'))
    expect(await page.getByRole('menuitem', { name: 'Show in folder', exact: true }).count()).toBe(1)
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: 'Download', exact: true }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename().endsWith('.gif')).toBe(true)
    await page.getByRole('alert').filter({ hasText: 'Download started' }).waitFor()
    const path = await download.path()
    expect(path).not.toBeNull()
    if (path === null) throw new Error('Browser download unavailable')
    expect(await readFile(path)).toEqual(GIF)
    await page.getByRole('img', { name: 'Original', exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click()
    await page.getByText('Copied', { exact: true }).waitFor()
    expect(await page.evaluate(async () => (await navigator.clipboard.read()).some(item => item.types.includes('image/png')))).toBe(true)
    await page.getByRole('img', { name: 'Remote', exact: true }).click({ button: 'right' })
    expect(await page.getByRole('menuitem', { name: 'Show in folder', exact: true }).isDisabled()).toBe(true)
    const remoteDownloadPromise = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: 'Download', exact: true }).click()
    const remoteDownload = await remoteDownloadPromise
    expect(await readFile((await remoteDownload.path()))).toEqual(GIF)
    await page.getByRole('img', { name: 'Remote', exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click()
    await page.getByText('Copied', { exact: true }).waitFor()
    expect(await page.evaluate(async () => (await navigator.clipboard.read()).some(item => item.types.includes('image/png')))).toBe(true)
    await page.getByRole('button', { name: 'Second file', exact: true }).click()
    await page.locator('[data-document-preview]').getByText('SECOND FILE', { exact: true }).waitFor()
    const firstTab = page.locator('[role="tab"]').filter({ hasText: 'first.txt' }).first()
    await firstTab.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close', exact: true }).waitFor()
    expect(await page.getByRole('menuitem', { name: 'Close', exact: true }).locator('svg[data-icon]').count()).toBe(1)
    await page.getByRole('menuitem', { name: 'Close', exact: true }).click()
    expect(await firstTab.count()).toBe(0)
    expect(await page.locator('[data-document-preview]').getByText('SECOND FILE', { exact: true }).count()).toBe(1)
    expect(tripwire.pageErrors).toEqual([])
  })

  it('copies a link address on a LAN HTTP page, which has no async Clipboard API', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-insecure-copy'))
    await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
    const notice = page.getByRole('alert').filter({ hasText: /Copied|Could not copy/ })
    // A notice left by an earlier copy would satisfy the wait below.
    await notice.waitFor({ state: 'detached' })
    // LAN HTTP pages are insecure contexts, which omit navigator.clipboard.
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }) })
    try {
      await page.getByRole('link', { name: 'Website', exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Copy link address', exact: true }).click()
      await notice.waitFor()
      expect(await notice.innerText()).toBe('Copied')
    } finally {
      await page.evaluate(() => { Reflect.deleteProperty(navigator, 'clipboard') })
    }
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://example.com/path?q=1#fragment')
    expect(tripwire.pageErrors).toEqual([])
  })

  it('keeps context-menu layout size during browser zoom and scrolls overflowing rows', async () => {
    const cdp = await page.context().newCDPSession(page)
    try {
      await page.setViewportSize({ width: 1291, height: 480 })
      await page.locator('[data-row-key="session:context-menu-first"]').click({ button: 'right' })
      const menu = page.getByRole('menu')
      await menu.waitFor()
      const unzoomed = await menu.evaluate((node) => {
        const rect = node.getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      })
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 3 })
      await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBe(3)
      await expect.poll(() => menu.evaluate((node, before) => {
        const rect = node.getBoundingClientRect()
        return Math.max(Math.abs(rect.x - before.x), Math.abs(rect.y - before.y),
          Math.abs(rect.width - before.width), Math.abs(rect.height - before.height))
      }, unzoomed)).toBeLessThan(1)
      expect(await menu.evaluate((node) => {
        const view = window.visualViewport!
        const rect = node.getBoundingClientRect()
        return rect.width > view.width || rect.height > view.height
      })).toBe(true)

      // A smaller layout viewport, rather than page zoom alone, makes this list overflow.
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
      await page.setViewportSize({ width: 1291, height: 180 })
      const rows = menu.locator('[role="presentation"]').first()
      await expect.poll(() => rows.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 3 })
      expect(await rows.evaluate((node) => {
        node.scrollTop = node.scrollHeight
        return node.scrollTop > 0
      })).toBe(true)
      await expect.poll(() => rows.evaluate((node) => {
        const last = [...node.querySelectorAll('[role="menuitem"]')].at(-1)!
        const row = last.getBoundingClientRect()
        const viewport = node.getBoundingClientRect()
        return row.top >= viewport.top - 1 && row.bottom <= viewport.bottom + 1
      })).toBe(true)
    } finally {
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
      await cdp.detach()
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1291, height: 768 })
    }
  })

  it('keeps the pointer-side edge when an open menu grows after opening', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-growth'))
    const row = page.locator('[data-row-key="session:context-menu-other"]')
    let grow: import('playwright').ElementHandle | undefined
    try {
      const box = (await row.boundingBox())!
      // Comfortable room below for the initial menu that the grown menu exceeds:
      // later growth extends downward under a cap instead of re-running the flips.
      await page.setViewportSize({ width: 1291, height: Math.round(box.y + 560) })
      const placed = (await row.boundingBox())!
      const pointer = { x: placed.x + placed.width / 2, y: placed.y + placed.height / 2 }
      await page.mouse.click(pointer.x, pointer.y, { button: 'right' })
      await page.getByRole('menuitem', { name: /Copy.*[Ii][Dd]/ }).waitFor()
      const initial = await menuRect(page)
      expect(initial.top).toBeCloseTo(pointer.y + 4, 0)
      grow = await page.addStyleTag({ content: 'div[data-menu-material] { --dsh-menu-row-height: 64px }' })
      await expect.poll(async () => (await menuRect(page)).height).toBeGreaterThan(initial.height)
      const after = await menuRect(page)
      expect(after.top).toBeCloseTo(initial.top, 0)
      expect(after.bottom).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight - 11))
    } finally {
      if (grow !== undefined) await grow.evaluate((element) => { (element as Element).remove() })
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1291, height: 768 })
    }
  })

  it('picks the roomier side and scrolls there when neither side fits the open menu', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-neither-side'))
    const row = page.locator('[data-row-key="session:context-menu-first"]')
    let grow: import('playwright').ElementHandle | undefined
    try {
      const placed = (await row.boundingBox())!
      // Both sides then fall short of the menu: below stays the roomier side, the
      // card pins there, and the rows scroll instead of jumping to the window frame.
      const pointer = { x: placed.x + placed.width / 2, y: placed.y + placed.height / 2 }
      await page.setViewportSize({ width: 1291, height: Math.max(Math.round(2 * pointer.y), 420) })
      await page.mouse.click(pointer.x, pointer.y, { button: 'right' })
      await page.getByRole('menuitem', { name: /Copy.*[Ii][Dd]/ }).waitFor()
      const initial = await menuRect(page)
      expect(initial.top).toBeCloseTo(pointer.y + 4, 0)
      const view = page.getByRole('menu').locator('[role="presentation"]').first()
      const scrollBefore = await view.evaluate(node => node.scrollHeight)
      grow = await page.addStyleTag({ content: 'div[data-menu-material] { --dsh-menu-row-height: 64px }' })
      await expect.poll(async () => await view.evaluate(node => node.scrollHeight)).toBeGreaterThan(scrollBefore)
      expect((await menuRect(page)).top).toBeCloseTo(initial.top, 0)
      await view.evaluate((node) => { node.scrollTop = node.scrollHeight })
      expect(await view.evaluate((node) => {
        const last = [...node.querySelectorAll('[role="menuitem"]')].at(-1)!.getBoundingClientRect()
        const card = node.getBoundingClientRect()
        return last.top >= card.top - 1 && last.bottom <= card.bottom + 1
      })).toBe(true)
    } finally {
      if (grow !== undefined) await grow.evaluate((element) => { (element as Element).remove() })
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1291, height: 768 })
    }
  })

  it('surfaces a link target and its text and Markdown copies without fetching it', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-link'))
    const unexpected: string[] = []
    let watching = false
    const watch = (request: import('playwright').Request): void => {
      if (watching && new URL(request.url()).hostname === 'example.com') unexpected.push(request.url())
    }
    page.on('request', watch)
    try {
      watching = true
      const link = page.getByRole('link', { name: 'Website', exact: true })
      await link.focus()
      await page.keyboard.press('Shift+F10')
      const menu = page.getByRole('menu')
      await menu.getByRole('menuitem', { name: 'Copy link address', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await link.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: 'Copy link address', exact: true }).waitFor()
      // The target row names the parsed host outside the keyboard walk.
      expect(await menu.getByText('example.com', { exact: true }).count()).toBe(1)
      expect(await menu.getByRole('menuitem').evaluateAll(rows =>
        rows.some(row => row.textContent?.includes('example.com')))).toBe(false)
      await menu.getByRole('menuitem', { name: 'Copy link text', exact: true }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Website')
      await link.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: 'Copy as Markdown link', exact: true }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('[Website](https://example.com/path?q=1#fragment)')
      const bold = page.getByRole('link', { name: 'Bold site', exact: true })
      await bold.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: 'Copy link text', exact: true }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Bold site')
      await bold.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: 'Copy as Markdown link', exact: true }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('[Bold site](<https://example.com/a_(b)?x=1>)')
      expect(unexpected).toEqual([])
      watching = false
    } finally {
      page.off('request', watch)
      await page.keyboard.press('Escape')
    }
  })

  it('keeps original preview open when dismissing its menu and fits both themes at the viewport edge', async () => {
    onTestFailed(() => saveFailureShot(page, 'context-menus-preview'))
    await page.getByRole('button', { name: 'View full image: Original', exact: true }).click()
    const preview = page.getByRole('dialog')
    await preview.waitFor()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await preview.getByRole('img').evaluate(element => element.dispatchEvent(new MouseEvent('contextmenu', { clientX: 1270, clientY: 735, bubbles: true })))
      const menu = page.getByRole('menu')
      await menu.getByRole('menuitem', { name: 'Copy image', exact: true }).waitFor()
      expect(await menu.getByRole('menuitem').evaluateAll(rows => rows.every(row => row.querySelector('svg[data-icon]')))).toBe(true)
      const box = await menu.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThan(1000)
      expect(box!.y).toBeGreaterThan(500)
      expect(box!.x + box!.width).toBeLessThanOrEqual(1291)
      expect(box!.y + box!.height).toBeLessThanOrEqual(768)
      await saveFailureShot(page, `context-menus-${colorScheme}`)
      await page.keyboard.press('Escape')
      expect(await menu.count()).toBe(0)
      expect(await preview.count()).toBe(1)
    }
    await page.keyboard.press('Escape')
    expect(await preview.count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  })

  it('offers completed Desktop destinations as toast text actions without enabling remote-image menu reveal', async () => {
    const native = await browser.newPage({ viewport: { width: 1291, height: 768 }, locale: 'en-US' })
    const opened = vi.spyOn(scaffold.ctx.desktopFiles, 'open').mockResolvedValue({ opened: true })
    try {
      const destinations = { download: join(scaffold.workspaceCwd, 'downloaded.gif'), saveAs: join(scaffold.workspaceCwd, 'saved.txt') }
      await native.addInitScript(({ platform, destinations }) => {
        Object.defineProperty(navigator, 'platform', { value: platform })
        Object.defineProperty(globalThis, 'dshDesktop', { value: { protocolVersion: 1, fileActions: {
          save: async ({ mode }: { mode: 'download' | 'saveAs' }) => ({ status: 'saved', path: destinations[mode] }),
        } } })
      }, { platform, destinations })
      await native.route('https://images.example/original.gif', route => route.fulfill({ body: GIF, contentType: 'image/gif' }))
      await native.goto(scaffold.authenticatedUrl)
      await native.evaluate((platform) => {
        document.documentElement.dataset.platform = platform === 'MacIntel' ? 'darwin' : platform === 'Win32' ? 'win32' : 'linux'
      }, platform)
      const group = native.locator('[data-row-key^="workspace:"]').filter({ hasText: 'Ungrouped' })
      if (await group.getAttribute('aria-expanded') !== 'true') await group.click()
      await native.locator('[data-row-key="session:context-menu-first"]').click()
      await native.getByText('CONTEXT_MENU_READY', { exact: true }).waitFor()
      for (const [mode, label, text, theme] of [
        ['download', 'Download', 'Download complete', 'light'],
        ['saveAs', 'Save as…', 'Saved', 'dark'],
      ] as const) {
        await native.emulateMedia({ colorScheme: theme })
        const trigger = mode === 'download'
          ? native.getByRole('img', { name: 'Remote', exact: true })
          : native.getByRole('button', { name: 'First file', exact: true })
        await trigger.click({ button: 'right' })
        await native.getByRole('menuitem', { name: label, exact: true }).click()
        const notice = native.getByRole('alert').filter({ hasText: text })
        const action = notice.getByRole('button', { name: platform === 'MacIntel' ? 'Show in Finder' : 'Show in folder', exact: true })
        await action.click()
        await notice.waitFor({ state: 'hidden' })
        await expect.poll(() => opened.mock.calls.at(-1)?.[0]).toEqual({ path: destinations[mode], action: 'reveal' })
      }
      expect(opened).toHaveBeenCalledTimes(2)
      await native.getByRole('img', { name: 'Remote', exact: true }).click({ button: 'right' })
      const reveal = native.getByRole('menuitem', { name: 'Show in folder', exact: true })
      await reveal.waitFor()
      expect(await reveal.isDisabled()).toBe(true)
    } finally {
      await native.close()
      opened.mockRestore()
    }
  })
})

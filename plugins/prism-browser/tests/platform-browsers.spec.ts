import { describe, expect, it } from 'vitest'
import { browserCatalog, browserLaunchSpec, detectInstalledBrowsers, openExtensionsPage } from '../src/platform-browsers.ts'

describe('platform browser catalog, detection, and launch specs', () => {
  it('orders the catalog chrome, edge, qq first and carries per-browser extension schemes', () => {
    const ids = browserCatalog('darwin').map(entry => entry.id)
    expect(ids).toEqual(['chrome', 'edge', 'qq', 'brave', 'vivaldi', 'arc', 'chromium'])
    const byId = new Map(browserCatalog('darwin').map(entry => [entry.id, entry] as const))
    expect(byId.get('qq')?.extensionsUrl).toBe('qqbrowser://extensions')
    expect(byId.get('edge')?.extensionsUrl).toBe('edge://extensions')
    expect(byId.get('chrome')?.extensionsUrl).toBe('chrome://extensions')
    expect(byId.get('brave')?.extensionsUrl).toBe('brave://extensions')
  })

  it('detects installed browsers from macOS app bundles only', () => {
    const installed = new Set(['/Applications/Google Chrome.app', '/Applications/Microsoft Edge.app'])
    const views = detectInstalledBrowsers('darwin', path => installed.has(path))
    const byId = new Map(views.map(view => [view.id, view] as const))
    expect(byId.get('chrome')?.installed).toBe(true)
    expect(byId.get('edge')?.installed).toBe(true)
    expect(byId.get('qq')?.installed).toBe(false)
    expect(byId.get('chromium')?.installed).toBe(false)
    expect(byId.get('chrome')?.extensionsUrl).toBe('chrome://extensions')
  })

  it('detects installed browsers from Windows executable paths', () => {
    // exists receives env-expanded paths; match by suffix to stay host-env independent.
    const views = detectInstalledBrowsers('win32', path => path.endsWith('msedge.exe'))
    const byId = new Map(views.map(view => [view.id, view] as const))
    expect(byId.get('edge')?.installed).toBe(true)
    expect(byId.get('chrome')?.installed).toBe(false)
    expect(byId.get('qq')?.installed).toBe(false)
  })

  it('detects installed browsers from Linux binaries', () => {
    const views = detectInstalledBrowsers('linux', path => path === '/usr/bin/chromium')
    const byId = new Map(views.map(view => [view.id, view] as const))
    expect(byId.get('chromium')?.installed).toBe(true)
    expect(byId.get('chrome')?.installed).toBe(false)
  })

  it('builds per-platform launch specs: open -a on darwin, direct exec on win32/linux', () => {
    const base = { id: 'chrome' as const, name: 'Chrome', extensionsUrl: 'chrome://extensions', color: '#4285F4', installed: true }
    expect(browserLaunchSpec('darwin', { ...base, macAppName: 'Google Chrome' }))
      .toEqual({ command: 'open', args: ['-a', 'Google Chrome', 'chrome://extensions'] })
    expect(browserLaunchSpec('win32', { ...base, winExe: 'C:\\Chrome\\chrome.exe' }))
      .toEqual({ command: 'C:\\Chrome\\chrome.exe', args: ['chrome://extensions'] })
    expect(browserLaunchSpec('linux', { ...base, linuxBin: '/usr/bin/google-chrome' }))
      .toEqual({ command: '/usr/bin/google-chrome', args: ['chrome://extensions'] })
    expect(browserLaunchSpec('darwin', { ...base })).toBeUndefined()
    expect(browserLaunchSpec('linux', { ...base, winExe: 'chrome.exe' })).toBeUndefined()
  })

  it('fails closed without launching for browsers absent from the catalog or the machine', () => {
    const unknown = openExtensionsPage(process.platform, 'netscape-navigator')
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain('not installed')
  })
})

/**
 * Chromium browser catalog and install detection for the Settings install guide.
 * Pure detection is injectable for tests; the open actions spawn real processes.
 * @module @prism/prism-browser/platform-browsers
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'

/** Browsers this plugin knows how to detect and open an extensions page in. */
export type KnownBrowserId = 'chrome' | 'edge' | 'qq' | 'brave' | 'vivaldi' | 'arc' | 'chromium'

interface BrowserCatalogEntry {
  readonly id: KnownBrowserId
  readonly name: string
  readonly extensionsUrl: string
  /** Brand dot color used by the Settings rows. */
  readonly color: string
  readonly mac?: { readonly appBundle: string; readonly appName: string }
  readonly win?: { readonly exeCandidates: readonly string[] }
  readonly linux?: { readonly binCandidates: readonly string[] }
}

/** Expand one `%VAR%rest` Windows path against the current environment. */
function expandWinPath(path: string): string {
  const match = /^%([^%]+)%(.*)$/u.exec(path)
  if (match === null) return path
  const value = process.env[match[1]!]
  return value === undefined ? path : `${value}${match[2]!}`
}

const MAC_APPS = '/Applications'

/** Static Chromium-family catalog in Settings display order. */
export function browserCatalog(platform: NodeJS.Platform): BrowserCatalogEntry[] {
  const win = (exeCandidates: readonly string[]) => ({ exeCandidates: exeCandidates.map(expandWinPath) })
  void platform
  return [
    {
      id: 'chrome',
      name: 'Chrome',
      extensionsUrl: 'chrome://extensions',
      color: '#4285F4',
      mac: { appBundle: `${MAC_APPS}/Google Chrome.app`, appName: 'Google Chrome' },
      win: win([
        '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe',
        '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe',
        '%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe',
      ]),
      linux: { binCandidates: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'] },
    },
    {
      id: 'edge',
      name: 'Edge',
      extensionsUrl: 'edge://extensions',
      color: '#0F6CBD',
      mac: { appBundle: `${MAC_APPS}/Microsoft Edge.app`, appName: 'Microsoft Edge' },
      win: win([
        '%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe',
        '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe',
      ]),
      linux: { binCandidates: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'] },
    },
    {
      id: 'qq',
      name: 'QQ',
      extensionsUrl: 'qqbrowser://extensions',
      color: '#12B7F5',
      mac: { appBundle: `${MAC_APPS}/QQ浏览器.app`, appName: 'QQ浏览器' },
      win: win([
        '%ProgramFiles(x86)%\\Tencent\\QQBrowser\\QQBrowser.exe',
        '%ProgramFiles%\\Tencent\\QQBrowser\\QQBrowser.exe',
      ]),
    },
    {
      id: 'brave',
      name: 'Brave',
      extensionsUrl: 'brave://extensions',
      color: '#FB542B',
      mac: { appBundle: `${MAC_APPS}/Brave Browser.app`, appName: 'Brave Browser' },
      win: win([
        '%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        '%LocalAppData%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      ]),
      linux: { binCandidates: ['/usr/bin/brave-browser', '/usr/bin/brave'] },
    },
    {
      id: 'vivaldi',
      name: 'Vivaldi',
      extensionsUrl: 'vivaldi://extensions',
      color: '#EF3939',
      mac: { appBundle: `${MAC_APPS}/Vivaldi.app`, appName: 'Vivaldi' },
      win: win([
        '%LocalAppData%\\Vivaldi\\Application\\vivaldi.exe',
        '%ProgramFiles%\\Vivaldi\\Application\\vivaldi.exe',
      ]),
      linux: { binCandidates: ['/usr/bin/vivaldi', '/usr/bin/vivaldi-stable'] },
    },
    {
      id: 'arc',
      name: 'Arc',
      extensionsUrl: 'arc://extensions',
      color: '#5E5CE6',
      mac: { appBundle: `${MAC_APPS}/Arc.app`, appName: 'Arc' },
      win: win(['%LocalAppData%\\Arc\\Application\\arc.exe']),
    },
    {
      id: 'chromium',
      name: 'Chromium',
      extensionsUrl: 'chrome://extensions',
      color: '#3C4043',
      mac: { appBundle: `${MAC_APPS}/Chromium.app`, appName: 'Chromium' },
      win: win([
        '%ProgramFiles%\\Chromium\\Application\\chrome.exe',
        '%LocalAppData%\\Chromium\\Application\\chrome.exe',
      ]),
      linux: { binCandidates: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'] },
    },
  ]
}

/** One catalog browser's install view for the Settings rows. */
export interface DetectedBrowser {
  readonly id: KnownBrowserId
  readonly name: string
  readonly extensionsUrl: string
  readonly color: string
  readonly installed: boolean
}

/** Detect which catalog browsers are installed, keeping catalog display order. */
export function detectInstalledBrowsers(
  platform: NodeJS.Platform,
  exists: (path: string) => boolean = existsSync,
): DetectedBrowser[] {
  return browserCatalog(platform).map((entry) => {
    const probes: string[] = []
    if (platform === 'darwin' && entry.mac !== undefined) probes.push(entry.mac.appBundle)
    if (platform === 'win32' && entry.win !== undefined) probes.push(...entry.win.exeCandidates)
    if (platform === 'linux' && entry.linux !== undefined) probes.push(...entry.linux.binCandidates)
    return {
      id: entry.id,
      name: entry.name,
      extensionsUrl: entry.extensionsUrl,
      color: entry.color,
      installed: probes.some(probe => exists(probe)),
    }
  })
}

/** Pure launch command for one detected browser (darwin uses `open -a`, others exec the binary). */
export function browserLaunchSpec(
  platform: NodeJS.Platform,
  entry: DetectedBrowser & { readonly macAppName?: string; readonly winExe?: string; readonly linuxBin?: string },
): { readonly command: string; readonly args: readonly string[] } | undefined {
  if (platform === 'darwin' && entry.macAppName !== undefined) {
    return { command: 'open', args: ['-a', entry.macAppName, entry.extensionsUrl] }
  }
  if (platform === 'win32' && entry.winExe !== undefined) {
    return { command: entry.winExe, args: [entry.extensionsUrl] }
  }
  if (platform === 'linux' && entry.linuxBin !== undefined) {
    return { command: entry.linuxBin, args: [entry.extensionsUrl] }
  }
  return undefined
}

interface ResolvedBrowser extends DetectedBrowser {
  readonly macAppName?: string
  readonly winExe?: string
  readonly linuxBin?: string
}

/** Resolve the catalog entry for `browserId` with its concrete launcher, or undefined. */
function resolveBrowser(platform: NodeJS.Platform, browserId: string): ResolvedBrowser | undefined {
  const entry = browserCatalog(platform).find(candidate => candidate.id === browserId)
  if (entry === undefined) return undefined
  const probes: string[] = []
  if (platform === 'darwin' && entry.mac !== undefined) probes.push(entry.mac.appBundle)
  if (platform === 'win32' && entry.win !== undefined) probes.push(...entry.win.exeCandidates)
  if (platform === 'linux' && entry.linux !== undefined) probes.push(...entry.linux.binCandidates)
  const exePath = probes.find(probe => existsSync(probe))
  if (exePath === undefined) return undefined
  return {
    id: entry.id,
    name: entry.name,
    extensionsUrl: entry.extensionsUrl,
    color: entry.color,
    installed: true,
    ...(platform === 'darwin' && entry.mac !== undefined ? { macAppName: entry.mac.appName } : {}),
    ...(platform === 'win32' ? { winExe: exePath } : {}),
    ...(platform === 'linux' ? { linuxBin: exePath } : {}),
  }
}

function spawnDetached(command: string, args: readonly string[]): void {
  const child = spawn(command, [...args], { detached: true, stdio: 'ignore' })
  child.unref()
}

/** Open the extensions page in the requested installed browser. */
export function openExtensionsPage(platform: NodeJS.Platform, browserId: string): { ok: boolean; error?: string } {
  const browser = resolveBrowser(platform, browserId)
  if (browser === undefined) {
    return { ok: false, error: `browser "${browserId}" is not installed on this machine` }
  }
  const spec = browserLaunchSpec(platform, browser)
  if (spec === undefined) {
    return { ok: false, error: `no launcher for browser "${browserId}" on ${platform}` }
  }
  try {
    spawnDetached(spec.command, spec.args)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Reveal the packaged extension folder in the platform file manager, opening the PARENT directory with the folder pre-selected — the load-unpacked dialog selects folders, so landing inside it forces a navigation step. */
export function openExtensionFolder(platform: NodeJS.Platform, folderPath: string): { ok: boolean; error?: string } {
  const spec = platform === 'darwin'
    ? { command: 'open', args: ['-R', folderPath] }
    : platform === 'win32'
      ? { command: 'explorer', args: ['/select,', folderPath] }
      : { command: 'xdg-open', args: [dirname(folderPath)] }
  try {
    spawnDetached(spec.command, spec.args)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

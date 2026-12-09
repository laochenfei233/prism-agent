/**
 * Real browser icons for the Settings install rows: on macOS the catalog
 * browser's `.icns` is converted to PNG with the system `sips` tool and cached
 * in memory. Platforms or browsers without a discoverable icon answer 404 and
 * the client falls back to its letter dot.
 * @module @prism/prism-browser/icons
 */

import { execFile } from 'node:child_process'
import { readdir, readFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { browserCatalog, type KnownBrowserId } from './platform-browsers.ts'

const ICON_SIZE = 64

/** Extracted PNG cache keyed by browser id. */
const iconCache = new Map<KnownBrowserId, Buffer>()

function execFileText(command: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], (error) => {
      if (error !== null && error !== undefined) reject(error)
      else resolve()
    })
  })
}

/** First `.icns` inside the app bundle's Resources directory. */
async function findIcns(appBundle: string): Promise<string | undefined> {
  const resources = join(appBundle, 'Contents', 'Resources')
  try {
    const entries = await readdir(resources)
    const icns = entries.filter(entry => entry.toLowerCase().endsWith('.icns'))
    // Prefer the conventional product icon over auxiliary ones (doc.icns etc.).
    const preferred = icns.find(name => /^(app|product|browser|chromium|chrome|electron)\.icns$/iu.test(name))
      ?? icns.find(name => !/doc|file|txt|image|audio|video|md|pdf|xls|ppt|xmind/iu.test(name))
    return preferred === undefined ? undefined : join(resources, preferred)
  } catch (error) {
    void error // No Resources directory: not a macOS app bundle.
    return undefined
  }
}

/**
 * Read the installed browser's real icon as PNG bytes, extracting and caching
 * on first request.
 * @param platform - current platform; only darwin extracts real icons today.
 * @param browserId - catalog browser id.
 * @returns PNG bytes, or undefined when no icon can be extracted.
 */
export async function readBrowserIconPng(
  platform: NodeJS.Platform,
  browserId: string,
): Promise<Buffer | undefined> {
  const entry = browserCatalog(platform).find(candidate => candidate.id === browserId)
  if (entry === undefined) return undefined
  const cached = iconCache.get(entry.id)
  if (cached !== undefined) return cached
  if (platform !== 'darwin' || entry.mac === undefined || !existsSync(entry.mac.appBundle)) {
    return undefined
  }
  const icns = await findIcns(entry.mac.appBundle)
  if (icns === undefined) return undefined

  const workDir = await mkdtemp(join(tmpdir(), 'prism-browser-icon-'))
  try {
    const converted = join(workDir, 'icon.png')
    await execFileText('sips', ['-s', 'format', 'png', icns, '--out', converted])
    await execFileText('sips', ['-z', String(ICON_SIZE), String(ICON_SIZE), converted])
    const png = await readFile(converted)
    iconCache.set(entry.id, png)
    return png
  } catch (error) {
    void error // sips missing or the icns unusable: fall back to the letter dot.
    return undefined
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      void cleanupError // Best-effort temp cleanup.
    })
  }
}

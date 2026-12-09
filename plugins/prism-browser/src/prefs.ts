/**
 * Persisted runtime preference for the Settings toggle (JSON next to the
 * pairing token). Missing file defaults to enabled; a corrupt file fails load.
 * @module @prism/prism-browser/prefs
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

interface PrefsDoc {
  readonly enabled: boolean
}

export class BrowserPrefsStore {
  private constructor(
    private readonly filePath: string,
    private enabledFlag: boolean,
  ) {}

  /**
   * Load the persisted preference, defaulting to enabled when absent.
   * @param filePath - absolute path of the prefs JSON document.
   * @returns initialized prefs store.
   */
  static async loadOrCreate(filePath: string): Promise<BrowserPrefsStore> {
    try {
      const raw = JSON.parse(await readFile(filePath, 'utf8')) as Partial<PrefsDoc>
      return new BrowserPrefsStore(filePath, raw.enabled !== false)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') return new BrowserPrefsStore(filePath, true)
      throw error
    }
  }

  /** Whether the browser tools are currently enabled for new model steps. */
  get enabled(): boolean {
    return this.enabledFlag
  }

  /**
   * Persist and apply a new enabled preference atomically.
   * @param value - next enabled state.
   */
  async setEnabled(value: boolean): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
    const tempPath = `${this.filePath}.${String(process.pid)}.tmp`
    await writeFile(tempPath, `${JSON.stringify({ enabled: value })}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, this.filePath)
    this.enabledFlag = value
  }
}

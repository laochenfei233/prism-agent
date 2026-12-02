/** Shared fixtures: a recorder server, plain config, and an isolated home. */

import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.ts'

/** One captured request: path, method, headers, and the raw body text. */
export interface CapturedRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: string
}

/**
 * A local recorder server: captures every request body verbatim and replies
 * with a fixed JSON echo of what it saw, so an adapter can stream the wire
 * truth back through the model seam.
 */
export class RecorderServer {
  private server: Server
  private requests: CapturedRequest[] = []

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        this.requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ seen: body }))
      })
    })
  }

  /** Start listening on an OS-assigned loopback port. */
  async listen(): Promise<void> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
  }

  /** The base URL requests should target. */
  get origin(): string {
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('recorder not listening')
    return `http://127.0.0.1:${address.port}`
  }

  /** Every request captured so far. */
  get captured(): CapturedRequest[] {
    return this.requests
  }

  /** Reset the capture list between scenarios. */
  reset(): void {
    this.requests = []
  }

  /** Find the first request whose path starts with the given prefix. */
  first(prefix: string): CapturedRequest | undefined {
    return this.requests.find(request => request.url.startsWith(prefix))
  }

  /** Stop listening. */
  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => this.server.close(error => error === undefined ? resolve() : reject(error)))
  }
}

/** A config with every protection on and plain (non-volatile) values. */
export function plainConfig(overrides: Partial<Config> = {}): Config {
  return {
    enabled: true,
    redactSecrets: true,
    redactEmails: true,
    redactPhones: true,
    redactNationalIds: true,
    redactLanIps: true,
    redactUsername: false,
    persistSalt: false,
    injectPromptGuidance: false,
    blockNotificationEvents: true,
    blockSessionLogUpload: true,
    maxEntries: 10_000,
    blockedHosts: ['deepseeksvc.com', 'telemetry.example.com'],
    customLiterals: [],
    customPatterns: [],
    ...overrides,
  }
}

/** An isolated temp harness home, removed on dispose. */
export function tempHome(): { home: string; dispose: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'prism-privacy-test-'))
  return { home, dispose: () => rmSync(home, { recursive: true, force: true }) }
}

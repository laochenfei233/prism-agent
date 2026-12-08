import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  authorizeBridgeUpgrade,
  isAllowedExtensionOrigin,
  isLoopbackHostHeader,
  PairingTokenStore,
} from '../src/token.ts'

const EXT_ORIGIN = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

describe('PairingTokenStore and WebSocket upgrade trust fence', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  })

  async function tempTokenPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'prism-browser-token-'))
    dirs.push(dir)
    return join(dir, 'token')
  }

  it('persists a 256-bit hex token with 0600 permissions, reloads it, and rotates cleanly', async () => {
    const file = await tempTokenPath()
    const first = await PairingTokenStore.loadOrCreate(file)
    expect(first.token).toMatch(/^[0-9a-f]{64}$/u)
    expect(first.fingerprint()).toMatch(/^[0-9a-f]{8}$/u)
    if (process.platform !== 'win32') {
      const info = await stat(file)
      expect(info.mode & 0o777).toBe(0o600)
    }

    const reloaded = await PairingTokenStore.loadOrCreate(file)
    expect(reloaded.token).toBe(first.token)
    expect(reloaded.verify(first.token)).toBe(true)
    expect(reloaded.verify('0'.repeat(64))).toBe(false)
    expect(reloaded.verify('short')).toBe(false)

    const oldToken = reloaded.token
    const oldFingerprint = reloaded.fingerprint()
    const rotated = await reloaded.rotate()
    expect(rotated).not.toBe(oldToken)
    expect(reloaded.verify(oldToken)).toBe(false)
    expect(reloaded.verify(rotated)).toBe(true)
    expect(reloaded.fingerprint()).not.toBe(oldFingerprint)

    const afterRotate = await PairingTokenStore.loadOrCreate(file)
    expect(afterRotate.token).toBe(rotated)
  })

  it('replaces a malformed persisted token file on startup', async () => {
    const file = await tempTokenPath()
    await writeFile(file, 'not-a-valid-token\n', 'utf8')
    const store = await PairingTokenStore.loadOrCreate(file)
    expect(store.token).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('validates loopback Host headers strictly against DNS rebinding', () => {
    expect(isLoopbackHostHeader('127.0.0.1:3080')).toBe(true)
    expect(isLoopbackHostHeader('localhost:3080')).toBe(true)
    expect(isLoopbackHostHeader('[::1]:3080')).toBe(true)
    expect(isLoopbackHostHeader('127.0.0.1')).toBe(true)
    expect(isLoopbackHostHeader('LOCALHOST:80')).toBe(true)

    expect(isLoopbackHostHeader(undefined)).toBe(false)
    expect(isLoopbackHostHeader('')).toBe(false)
    expect(isLoopbackHostHeader('evil.example:3080')).toBe(false)
    expect(isLoopbackHostHeader('127.0.0.1.evil.example:3080')).toBe(false)
    expect(isLoopbackHostHeader('0x7f.0.0.1:3080')).toBe(false)
    expect(isLoopbackHostHeader('user@127.0.0.1:3080')).toBe(false)
    expect(isLoopbackHostHeader('127.0.0.1:3080/path')).toBe(false)
  })

  it('restricts Origin headers to absent or chrome-extension://<32 lowercase a-p>', () => {
    expect(isAllowedExtensionOrigin(undefined)).toBe(true)
    expect(isAllowedExtensionOrigin(EXT_ORIGIN)).toBe(true)
    expect(isAllowedExtensionOrigin('chrome-extension://abcdefghijklmnopponmlkjihgfedcba')).toBe(true)

    expect(isAllowedExtensionOrigin('https://evil.example')).toBe(false)
    expect(isAllowedExtensionOrigin('http://127.0.0.1:3080')).toBe(false)
    expect(isAllowedExtensionOrigin('null')).toBe(false)
    expect(isAllowedExtensionOrigin('chrome-extension://short')).toBe(false)
    expect(isAllowedExtensionOrigin('chrome-extension://qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq')).toBe(false)
    expect(isAllowedExtensionOrigin('chrome-extension://AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBe(false)
  })

  it('enforces Host, Origin, and constant-time token checks in authorizeBridgeUpgrade', async () => {
    const store = await PairingTokenStore.loadOrCreate(await tempTokenPath())
    const validUrl = new URL(`http://127.0.0.1:3080/prism-browser/ws?token=${store.token}`)
    const noTokenUrl = new URL('http://127.0.0.1:3080/prism-browser/ws')

    expect(authorizeBridgeUpgrade({
      headers: { host: 'evil.example:3080', origin: EXT_ORIGIN },
      url: validUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 403 })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', origin: 'https://evil.example' },
      url: validUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 403 })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', origin: EXT_ORIGIN },
      url: noTokenUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 401 })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', origin: EXT_ORIGIN },
      url: new URL(`http://127.0.0.1:3080/prism-browser/ws?token=${'f'.repeat(64)}`),
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 401 })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', origin: ['https://evil.example', 'https://other.example'] },
      url: validUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 403 })

    expect(authorizeBridgeUpgrade({
      headers: { host: ['127.0.0.1:3080', 'evil.example:3080'], origin: EXT_ORIGIN },
      url: validUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 403 })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', authorization: [`Bearer ${store.token}`, 'Bearer other'] },
      url: noTokenUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'deny', status: 401 })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', origin: EXT_ORIGIN },
      url: validUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'allow' })

    expect(authorizeBridgeUpgrade({
      headers: { host: '127.0.0.1:3080', authorization: `Bearer ${store.token}` },
      url: noTokenUrl,
      transport: 'upgrade',
    }, store)).toEqual({ kind: 'allow' })
  })
})

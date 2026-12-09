/**
 * Persistent pairing token store and WebSocket upgrade trust fence.
 *
 * The pairing token protects the local WebSocket bridge against unauthorized
 * processes or other browser extensions. The upgrade fence also enforces a
 * loopback `Host` header (DNS-rebinding defense) and restricts browser `Origin`
 * headers strictly to `chrome-extension://<32 lowercase a-p chars>`.
 *
 * @module @prism/prism-browser/token
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { WebAdmission, WebAuthRequest } from '@deepseek-ai/dsh-host-webserver'

/** Pattern matching a 256-bit lowercase hex pairing token. */
const TOKEN_PATTERN = /^[0-9a-f]{64}$/u

/** Pattern matching Chrome/Chromium extension origins (`chrome-extension://<32 a-p>`). */
const EXTENSION_ORIGIN_PATTERN = /^chrome-extension:\/\/[a-p]{32}$/u

/** Generate a fresh 256-bit hex pairing token. */
function generateToken(): string {
  return randomBytes(32).toString('hex')
}

/**
 * Atomically write a mode-`0600` token file inside a mode-`0700` parent directory.
 * @param filePath - destination path for the pairing token.
 * @param token - validated 64-char hex token.
 */
async function writeTokenFile(filePath: string, token: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tempPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
    await chmod(tempPath, 0o600).catch((error: unknown) => {
      void error // Windows filesystems ignore POSIX chmod modes.
    })
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch((cleanupError: unknown) => {
      void cleanupError // Best-effort cleanup of temp file after write/rename failure.
    })
    throw error
  }
}

/**
 * Manage the persisted pairing secret for `/prism-browser/ws`.
 */
export class PairingTokenStore {
  private current: string

  private constructor(
    private readonly filePath: string,
    initial: string,
  ) {
    this.current = initial
  }

  /**
   * Load an existing valid 256-bit hex token from `filePath`, or generate and
   * persist a new one atomically when missing or malformed.
   * @param filePath - absolute path to the token file.
   * @returns initialized token store.
   */
  static async loadOrCreate(filePath: string): Promise<PairingTokenStore> {
    let existing: string | undefined
    try {
      const raw = (await readFile(filePath, 'utf8')).trim()
      if (TOKEN_PATTERN.test(raw)) existing = raw
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT') throw error
    }
    if (existing !== undefined) {
      return new PairingTokenStore(filePath, existing)
    }
    const fresh = generateToken()
    await writeTokenFile(filePath, fresh)
    return new PairingTokenStore(filePath, fresh)
  }

  /** Current active pairing token (for owner-authenticated pairing URL display). */
  get token(): string {
    return this.current
  }

  /**
   * Short non-secret SHA-256 prefix for UI diagnostics.
   * @returns 8-character lowercase hex fingerprint.
   */
  fingerprint(): string {
    return createHash('sha256').update(this.current).digest('hex').slice(0, 8)
  }

  /**
   * Constant-time verification of a caller-supplied pairing token.
   * @param candidate - raw candidate token string.
   * @returns whether the candidate equals the active pairing token.
   */
  verify(candidate: string | undefined | null): boolean {
    if (typeof candidate !== 'string' || candidate.length === 0) return false
    const expected = Buffer.from(this.current, 'utf8')
    const provided = Buffer.from(candidate, 'utf8')
    if (expected.length !== provided.length) return false
    return timingSafeEqual(expected, provided)
  }

  /**
   * Generate, persist, and activate a new pairing token.
   * @returns the newly persisted pairing token.
   */
  async rotate(): Promise<string> {
    const fresh = generateToken()
    await writeTokenFile(this.filePath, fresh)
    this.current = fresh
    return fresh
  }
}

/** Read a single lowercase HTTP header, flagging multi-valued arrays explicitly so security checks fail closed. */
function readHeader(
  headers: WebAuthRequest['headers'],
  name: string,
): { present: false } | { present: true; value: string } | { present: true; multiple: true } {
  if (headers instanceof Headers) {
    const value = headers.get(name)
    return value === null ? { present: false } : { present: true, value }
  }
  const value = headers[name]
  if (value === undefined) return { present: false }
  if (typeof value === 'string') return { present: true, value }
  if (Array.isArray(value)) {
    if (value.length === 0) return { present: false }
    if (value.length === 1 && typeof value[0] === 'string') return { present: true, value: value[0] }
    return { present: true, multiple: true }
  }
  return { present: false }
}

/**
 * Verify that an HTTP `Host` header is a canonical loopback authority (`127.0.0.1`,
 * `localhost`, or `[::1]`, with optional numeric port and no credentials/path).
 * @param hostHeader - raw `Host` header string.
 * @returns true when the authority is strictly loopback.
 */
export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined || hostHeader.trim() !== hostHeader || hostHeader.length === 0) {
    return false
  }
  if (hostHeader.includes('/') || hostHeader.includes('@') || hostHeader.includes('\\')) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(`http://${hostHeader}`)
  } catch (error) {
    void error // Malformed Host header is denied.
    return false
  }
  const canonical = parsed.port === '' ? parsed.hostname : `${parsed.hostname}:${parsed.port}`
  // Reject non-canonical spellings like 0x7f.0.0.1, leading zeros on ports, or dangling colons.
  const lower = hostHeader.toLowerCase()
  const matchesCanonical = canonical === lower || (parsed.port === '' && `${parsed.hostname}:80` === lower)
  if (!matchesCanonical) return false
  return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]'
}

/**
 * Verify that an HTTP `Origin` header is either absent (non-browser client) or a
 * Chrome/Chromium extension origin (`chrome-extension://<32 a-p chars>`).
 * @param originHeader - raw `Origin` header value.
 * @returns true when the origin is admitted for the browser extension bridge.
 */
export function isAllowedExtensionOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined) return true
  return EXTENSION_ORIGIN_PATTERN.test(originHeader)
}

/**
 * Authorize one HTTP upgrade request targeting `/prism-browser/ws`.
 * Enforces loopback `Host`, extension-only `Origin`, and a valid credential:
 * the constant-time pairing token, or — when a code store is supplied — a live
 * one-time pairing code (the quick-connect flow; the bridge then sends the
 * durable pairing URL in-band after the handshake).
 * @param request - upgrade request facts from `webserver/authorize`.
 * @param store - active pairing token store.
 * @param codes - optional one-time pairing-code store.
 * @returns admission decision (`allow`, `403`, or `401`).
 */
export function authorizeBridgeUpgrade(
  request: WebAuthRequest,
  store: PairingTokenStore,
  codes?: { isValid(candidate: string | undefined | null): boolean },
): WebAdmission {
  const host = readHeader(request.headers, 'host')
  if (!host.present || 'multiple' in host || !isLoopbackHostHeader(host.value)) {
    return { kind: 'deny', status: 403 }
  }
  const origin = readHeader(request.headers, 'origin')
  if (origin.present && ('multiple' in origin || !isAllowedExtensionOrigin(origin.value))) {
    return { kind: 'deny', status: 403 }
  }
  const auth = readHeader(request.headers, 'authorization')
  if (auth.present && 'multiple' in auth) {
    return { kind: 'deny', status: 401 }
  }
  const bearer = auth.present ? /^Bearer\s+(\S+)$/iu.exec(auth.value)?.[1] : undefined
  const queryToken = request.url.searchParams.get('token')
  const code = request.url.searchParams.get('code')
  const codeValid = code !== null && (codes?.isValid(code) ?? false)
  const tokenValid = store.verify(bearer ?? queryToken)
  return codeValid || tokenValid
    ? { kind: 'allow' }
    : { kind: 'deny', status: 401 }
}

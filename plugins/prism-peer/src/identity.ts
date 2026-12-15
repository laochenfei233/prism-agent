/** Device keys, fingerprints, signing, and local identity persistence. */
import {
  createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes,
  sign as signBytes, verify as verifyBytes,
} from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { canonicalJson } from './canonical.ts'
import type { DeviceIdentity, DevicePublicKey } from './types.ts'

/** Generate a fresh Ed25519 signing key and X25519 encryption key. */
export function generateIdentity(name = 'Prism device'): DeviceIdentity {
  const signing = generateKeyPairSync('ed25519')
  const encryption = generateKeyPairSync('x25519')
  const signingKey = signing.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
  const signingSecret = signing.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')
  const encryptionKey = encryption.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
  const encryptionSecret = encryption.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')
  return {
    id: fingerprint(signingKey), name, signingKey, signingSecret, encryptionKey, encryptionSecret,
  }
}

/** Derive the stable device fingerprint from its signing public key. */
export function fingerprint(signingKey: string): string {
  return createHash('sha256').update(Buffer.from(signingKey, 'base64url')).digest('base64url')
}

/** Drop secret material when publishing a device identity. */
export function publicKeyOf(identity: DeviceIdentity | DevicePublicKey): DevicePublicKey {
  return {
    id: identity.id, name: identity.name, signingKey: identity.signingKey, encryptionKey: identity.encryptionKey,
  }
}

/** Sign a UTF-8 message with the device's Ed25519 key. */
export function signMessage(identity: DeviceIdentity, message: string): string {
  return signBytes(null, Buffer.from(message, 'utf8'), createPrivateKey({
    key: Buffer.from(identity.signingSecret, 'base64url'), format: 'der', type: 'pkcs8',
  })).toString('base64url')
}

/** Verify a signature against a base64url DER SPKI Ed25519 key. */
export function verifyMessage(signingKey: string, message: string, signature: string): boolean {
  try {
    return verifyBytes(null, Buffer.from(message, 'utf8'), {
      key: createPublicKey({ key: Buffer.from(signingKey, 'base64url'), format: 'der', type: 'spki' }),
      format: 'der', type: 'spki',
    }, Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}

/** Validate that a public key carries a matching fingerprint and usable DER keys. */
export function isValidPublicKey(value: unknown): value is DevicePublicKey & Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.name !== 'string'
    || typeof record.signingKey !== 'string' || typeof record.encryptionKey !== 'string') return false
  if (record.name.length === 0 || record.name.length > 80) return false
  if (fingerprint(record.signingKey) !== record.id) return false
  try {
    createPublicKey({ key: Buffer.from(record.signingKey, 'base64url'), format: 'der', type: 'spki' })
    createPublicKey({ key: Buffer.from(record.encryptionKey, 'base64url'), format: 'der', type: 'spki' })
    return true
  } catch {
    return false
  }
}

/** Sign a canonical JSON payload and return the envelope string. */
export function signPayload(payload: object, identity: DeviceIdentity): string {
  const body = canonicalJson(payload)
  return `prism-peer:1:${Buffer.from(body, 'utf8').toString('base64url')}.${signMessage(identity, body)}`
}

/** Verify and decode a signed payload envelope against its embedded public key. */
export function readSignedPayload(token: string, maxBytes = 16_384): { payload: Record<string, unknown>; signingKey: string } | undefined {
  if (typeof token !== 'string' || token.length > maxBytes) return undefined
  if (!token.startsWith('prism-peer:1:')) return undefined
  const rest = token.slice('prism-peer:1:'.length)
  const dot = rest.lastIndexOf('.')
  if (dot <= 0) return undefined
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(rest.slice(0, dot), 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const record = payload as Record<string, unknown>
  if (!isValidPublicKey(record)) return undefined
  const body = canonicalJson(record)
  if (!verifyMessage(record.signingKey, body, rest.slice(dot + 1))) return undefined
  return { payload: record, signingKey: record.signingKey }
}

/** File-backed identity store; the file is private to the current OS user. */
export class IdentityStore {
  constructor(private readonly filePath: string) {}

  /** Load the existing identity or create and persist a fresh one. */
  async loadOrCreate(name = 'Prism device'): Promise<DeviceIdentity> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as Record<string, unknown>
      if (!isValidIdentity(parsed)) throw new Error('stored identity is invalid')
      return parsed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const identity = generateIdentity(name)
      await this.save(identity)
      return identity
    }
  }

  /** Atomically persist an identity with owner-only permissions. */
  async save(identity: DeviceIdentity): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
    const temp = `${this.filePath}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(temp, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 })
    await rename(temp, this.filePath)
    await chmod(this.filePath, 0o600)
  }
}

/** Validate a stored identity, including key/fingerprint agreement. */
export function isValidIdentity(value: unknown): value is DeviceIdentity {
  if (!isValidPublicKey(value)) return false
  if (typeof value.signingSecret !== 'string' || typeof value.encryptionSecret !== 'string') return false
  try {
    const signing = createPrivateKey({ key: Buffer.from(value.signingSecret, 'base64url'), format: 'der', type: 'pkcs8' })
    const encryption = createPrivateKey({ key: Buffer.from(value.encryptionSecret, 'base64url'), format: 'der', type: 'pkcs8' })
    return createPublicKey(signing).export({ type: 'spki', format: 'der' }).toString('base64url') === value.signingKey
      && createPublicKey(encryption).export({ type: 'spki', format: 'der' }).toString('base64url') === value.encryptionKey
  } catch {
    return false
  }
}

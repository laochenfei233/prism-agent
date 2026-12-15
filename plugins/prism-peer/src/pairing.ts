/** Invitation encoding, verification, pairing code, and trust persistence. */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isIP } from 'node:net'
import { canonicalJson } from './canonical.ts'
import { isValidPublicKey, publicKeyOf, readSignedPayload, signPayload } from './identity.ts'
import type {
  AcceptPayload, DeviceIdentity, DevicePublicKey, InvitePayload, PeerCandidate, PeerPermission, TrustedDevice,
} from './types.ts'

const MAX_CANDIDATES = 32

/** Validate and normalize candidate host/port values. */
export function normalizeCandidates(input: unknown): PeerCandidate[] | undefined {
  if (!Array.isArray(input) || input.length > MAX_CANDIDATES) return undefined
  const seen = new Set<string>()
  const normalized: PeerCandidate[] = []
  for (const candidate of input) {
    if (candidate === null || typeof candidate !== 'object') return undefined
    const host = (candidate as Record<string, unknown>).host
    const port = (candidate as Record<string, unknown>).port
    if (typeof host !== 'string' || host.length === 0 || host.length > 253 || typeof port !== 'number'
      || !Number.isInteger(port) || port < 1 || port > 65535) return undefined
    if (isIP(host) === 0 && !/^[a-z0-9.-]+$/i.test(host)) return undefined
    const key = `${host.toLowerCase()}:${port}`
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push({ host, port })
  }
  return normalized
}

/** Create a single-use invitation signed by this device. */
export function createInvite(
  identity: DeviceIdentity,
  options: { ttlMs?: number; candidates?: readonly PeerCandidate[]; now?: number },
): string {
  const now = options.now ?? Date.now()
  const payload: InvitePayload = {
    v: 1, kind: 'invite', ...publicKeyOf(identity),
    nonce: randomBytes(16).toString('base64url'),
    exp: now + (options.ttlMs ?? 10 * 60_000),
    candidates: normalizeCandidates(options.candidates ?? []) ?? [],
  }
  return signPayload(payload, identity)
}

/** Decode and verify an invitation without trusting its payload. */
export function readInvite(token: string, now = Date.now()): InvitePayload | undefined {
  const decoded = readSignedPayload(token)
  if (decoded === undefined) return undefined
  const payload = decoded.payload
  if (payload.v !== 1 || payload.kind !== 'invite') return undefined
  if (typeof payload.nonce !== 'string' || payload.nonce.length < 16 || payload.nonce.length > 64) return undefined
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= now) return undefined
  const candidates = normalizeCandidates(payload.candidates)
  if (candidates === undefined) return undefined
  return { ...(payload as unknown as InvitePayload), candidates }
}

/** Build the responder's signed acceptance and the shared verification code. */
export function createAccept(
  invite: InvitePayload,
  identity: DeviceIdentity,
  options: { ttlMs?: number; candidates?: readonly PeerCandidate[]; now?: number },
): { token: string; code: string } {
  const now = options.now ?? Date.now()
  const payload: AcceptPayload = {
    v: 1, kind: 'accept', ...publicKeyOf(identity),
    nonce: randomBytes(16).toString('base64url'),
    exp: now + (options.ttlMs ?? 10 * 60_000),
    inviter: invite.id,
    inviteNonce: invite.nonce,
    candidates: normalizeCandidates(options.candidates ?? []) ?? [],
  }
  return { token: signPayload(payload, identity), code: pairingCode(invite, payload) }
}

/** Verify an acceptance against the invitation it answers. */
export function readAccept(token: string, invite: InvitePayload, now = Date.now()): AcceptPayload | undefined {
  const decoded = readSignedPayload(token)
  if (decoded === undefined) return undefined
  const payload = decoded.payload
  if (payload.v !== 1 || payload.kind !== 'accept') return undefined
  if (payload.inviter !== invite.id || payload.inviteNonce !== invite.nonce) return undefined
  if (typeof payload.nonce !== 'string' || payload.nonce.length < 16 || payload.nonce.length > 64) return undefined
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= now) return undefined
  const candidates = normalizeCandidates(payload.candidates)
  if (candidates === undefined) return undefined
  return { ...(payload as unknown as AcceptPayload), candidates }
}

/** Six-digit code both devices derive from the two identities and nonces. */
export function pairingCode(invite: Pick<InvitePayload, 'id' | 'nonce' | 'signingKey'>, accept: Pick<AcceptPayload, 'id' | 'nonce' | 'signingKey'>): string {
  const [firstId, secondId] = [invite.id, accept.id].sort()
  const [firstNonce, secondNonce] = [invite.nonce, accept.nonce].sort()
  const material = canonicalJson({
    v: 1, firstId, secondId, firstNonce, secondNonce, firstKey: invite.signingKey, secondKey: accept.signingKey,
  })
  const digest = createHash('sha256').update(material).digest()
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}

/** Trust store and single-use invitation ledger persisted as JSON. */
export class PairingStore {
  #devices: Record<string, TrustedDevice> = {}
  #consumed: Record<string, number> = {}
  #loaded = false

  constructor(private readonly filePath: string) {}

  /** Load persisted trust records once. */
  async load(now = Date.now()): Promise<void> {
    if (this.#loaded) return
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as { devices?: Record<string, TrustedDevice>; consumed?: Record<string, number> }
      if (parsed.devices !== undefined) {
        for (const [id, record] of Object.entries(parsed.devices)) {
          if (record?.key !== undefined && isValidPublicKey(record.key) && record.key.id === id
            && (record.permission === 'observe' || record.permission === 'control')) this.#devices[id] = record
        }
      }
      if (parsed.consumed !== undefined) {
        for (const [nonce, exp] of Object.entries(parsed.consumed)) if (typeof exp === 'number' && exp > now) this.#consumed[nonce] = exp
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.#loaded = true
  }

  #persist(): Promise<void> {
    const payload = `${JSON.stringify({ devices: this.#devices, consumed: this.#consumed }, null, 2)}\n`
    return (async () => {
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
      const temp = `${this.filePath}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(temp, payload, { mode: 0o600 })
      await rename(temp, this.filePath)
    })()
  }

  /** Return a trust record only if the presented key matches the stored key. */
  trustedById(id: string): TrustedDevice | undefined {
    return this.#devices[id]
  }

  trusted(key: DevicePublicKey): TrustedDevice | undefined {
    const record = this.#devices[key.id]
    if (record === undefined) return undefined
    if (record.key.signingKey !== key.signingKey || record.key.encryptionKey !== key.encryptionKey) return undefined
    return record
  }

  /** Record a verified peer, defaulting to read-only access. */
  async trust(key: DevicePublicKey, permission: PeerPermission = 'observe'): Promise<TrustedDevice> {
    if (!isValidPublicKey(key)) throw new Error('prism-peer: invalid peer key')
    const record: TrustedDevice = { key: publicKeyOf(key), permission, pairedAt: new Date().toISOString() }
    this.#devices[key.id] = record
    await this.#persist()
    return record
  }

  /** Change an existing device's permission. */
  async setPermission(id: string, permission: PeerPermission): Promise<void> {
    const record = this.#devices[id]
    if (record === undefined) throw new Error('prism-peer: device is not paired')
    this.#devices[id] = { ...record, permission }
    await this.#persist()
  }

  /** Revoke a device and its trust record. */
  async revoke(id: string): Promise<void> {
    delete this.#devices[id]
    await this.#persist()
  }

  /** List paired devices. */
  devices(): readonly TrustedDevice[] {
    return Object.values(this.#devices)
  }

  /** Mark an invitation nonce consumed; return false for a replay or expired value. */
  async consume(nonce: string, exp: number, now = Date.now()): Promise<boolean> {
    if (exp <= now) return false
    if (this.#consumed[nonce] !== undefined) return false
    for (const [key, value] of Object.entries(this.#consumed)) if (value <= now) delete this.#consumed[key]
    this.#consumed[nonce] = exp
    await this.#persist()
    return true
  }
}

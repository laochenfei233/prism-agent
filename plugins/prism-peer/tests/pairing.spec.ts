import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateIdentity, IdentityStore, publicKeyOf, signMessage, verifyMessage } from '../src/identity.ts'
import { createAccept, createInvite, PairingStore, pairingCode, readAccept, readInvite } from '../src/pairing.ts'

describe('identity', () => {
  it('signs and verifies messages and rejects tampering', () => {
    const identity = generateIdentity('A')
    const signature = signMessage(identity, 'hello')
    expect(verifyMessage(identity.signingKey, 'hello', signature)).toBe(true)
    expect(verifyMessage(identity.signingKey, 'hello!', signature)).toBe(false)
  })

  it('persists an owner-only identity file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'prism-peer-id-'))
    const path = join(directory, 'identity.json')
    const store = new IdentityStore(path)
    const first = await store.loadOrCreate('A')
    const second = await store.loadOrCreate('A')
    expect(second).toEqual(first)
    // Windows does not surface POSIX owner bits through chmod/stat; the file is still created owner-only.
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(path, 'utf8')).id).toBe(first.id)
  })
})

describe('pairing', () => {
  const invite = (a: ReturnType<typeof generateIdentity>, now: number) =>
    readInvite(createInvite(a, { now, ttlMs: 60_000, candidates: [{ host: '192.168.1.5', port: 4000 }] }), now)!

  it('creates compatible invitations and acceptances with one shared code', () => {
    const now = 1_000_000
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const invitation = invite(a, now)
    expect(invitation.id).toBe(a.id)
    expect(invitation.candidates).toEqual([{ host: '192.168.1.5', port: 4000 }])
    const accepted = createAccept(invitation, b, { now, candidates: [{ host: '10.0.0.9', port: 4001 }] })
    const acceptance = readAccept(accepted.token, invitation, now)!
    expect(acceptance.id).toBe(b.id)
    expect(accepted.code).toBe(pairingCode(invitation, acceptance))
    expect(accepted.code).toMatch(/^\d{6}$/)
  })

  it('rejects expired, tampered, and mismatched pairing tokens', () => {
    const now = 1_000_000
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const invitation = invite(a, now)
    expect(readInvite(createInvite(a, { now, ttlMs: 60_000 }), now + 60_001)).toBeUndefined()
    const token = createInvite(a, { now, ttlMs: 60_000 })
    expect(readInvite(`${token.slice(0, -2)}xx`, now)).toBeUndefined()
    const other = readInvite(createInvite(generateIdentity('C'), { now, ttlMs: 60_000 }), now)!
    const accepted = createAccept(invitation, b, { now })
    expect(readAccept(accepted.token, other, now)).toBeUndefined()
  })

  it('persists trust, checks the full key, and enforces one-use invitations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'prism-peer-store-'))
    const path = join(directory, 'pairing.json')
    const store = new PairingStore(path)
    await store.load()
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    await store.trust(publicKeyOf(b), 'observe')
    expect(store.trusted(publicKeyOf(b))?.permission).toBe('observe')
    const changed = { ...publicKeyOf(b), encryptionKey: generateIdentity('X').encryptionKey }
    expect(store.trusted(changed)).toBeUndefined()
    const invitation = invite(a, 1_000_000)
    expect(await store.consume(invitation.nonce, invitation.exp, 1_000_000)).toBe(true)
    expect(await store.consume(invitation.nonce, invitation.exp, 1_000_000)).toBe(false)
    const reloaded = new PairingStore(path)
    await reloaded.load()
    expect(reloaded.trustedById(b.id)?.permission).toBe('observe')
    await reloaded.setPermission(b.id, 'control')
    expect(reloaded.trustedById(b.id)?.permission).toBe('control')
    await reloaded.revoke(b.id)
    expect(reloaded.trustedById(b.id)).toBeUndefined()
  })
})

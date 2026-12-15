/**
 * Manual two-machine probe for the peer UDP link. This is a development
 * diagnostic, not a packaged application entry point.
 *
 *   tsx scripts/network-probe.ts listen --port 47654
 *   tsx scripts/network-probe.ts connect --host A --port 47654 --invite <token>
 */
import { networkInterfaces } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { randomBytes } from 'node:crypto'
import { generateIdentity, publicKeyOf } from '../src/identity.ts'
import { createAccept, createInvite, pairingCode, readAccept, readInvite } from '../src/pairing.ts'
import { PeerEndpoint } from '../src/transport.ts'
import type { DevicePublicKey, PeerCandidate } from '../src/types.ts'

type Args = Record<string, string | true>

function parseArgs(argv: string[]): Args {
  const result: Args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === undefined || !value.startsWith('--')) continue
    const key = value.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      result[key] = next
      index += 1
    } else {
      result[key] = true
    }
  }
  return result
}

function localCandidates(port: number): PeerCandidate[] {
  const result: PeerCandidate[] = [{ host: '127.0.0.1', port }]
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry.internal && entry.family === 'IPv4') result.push({ host: entry.address, port })
    }
  }
  return result
}

function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  return rl.question(`${question}\n`).finally(() => rl.close())
}

async function listen(args: Args): Promise<void> {
  const identity = generateIdentity(`probe-${randomBytes(3).toString('hex')}`)
  const port = Number(typeof args.port === 'string' ? args.port : 47654)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid --port')
  const trusted = new Map<string, DevicePublicKey>()
  const endpoint = new PeerEndpoint(identity, id => trusted.get(id), (_peer, data) => {
    console.log(`RECEIVED: ${Buffer.from(data).toString('utf8')}`)
  })
  const actual = await endpoint.listen(port, '0.0.0.0')
  const candidates = localCandidates(actual)
  console.log('LOCAL CANDIDATES:', candidates.map(item => `${item.host}:${item.port}`).join(', '))
  const invite = createInvite(identity, { ttlMs: 10 * 60_000, candidates })
  console.log(`INVITE: ${invite}`)
  const acceptToken = await ask('Paste the ACCEPT token from the other machine:')
  const invitePayload = readInvite(invite)
  if (invitePayload === undefined) throw new Error('invite could not be re-read')
  const accepted = readAccept(acceptToken.trim(), invitePayload)
  if (accepted === undefined) throw new Error('accept token is invalid or expired')
  const code = pairingCode(invitePayload, accepted)
  console.log(`CODE: ${code}`)
  await ask('Compare CODE with the other machine, then press Enter to trust the peer:')
  trusted.set(accepted.id, publicKeyOf(accepted))
  console.log('LISTENING for the peer handshake...')
  await new Promise<void>((resolve) => {
    const timer = setInterval(async () => {
      if (!endpoint.isConnected(accepted.id)) return
      clearInterval(timer)
      console.log('CONNECTED; sending ping')
      await endpoint.send(accepted.id, Buffer.from('ping', 'utf8'))
      resolve()
    }, 200)
    setTimeout(() => {
      clearInterval(timer)
      console.error('TIMEOUT waiting for handshake')
      process.exitCode = 1
      resolve()
    }, 120_000)
  })
  await new Promise(resolve => setTimeout(resolve, 8_000))
  endpoint.dispose()
}

async function connect(args: Args): Promise<void> {
  const inviteToken = args.invite
  const host = args.host
  const port = Number(typeof args.port === 'string' ? args.port : 0)
  if (typeof inviteToken !== 'string' || typeof host !== 'string' || !Number.isInteger(port) || port < 1) {
    throw new Error('usage: connect --host <ip-or-host> --port <udp-port> --invite <token>')
  }
  const invite = readInvite(inviteToken)
  if (invite === undefined) throw new Error('invite token is invalid or expired')
  const identity = generateIdentity(`probe-${randomBytes(3).toString('hex')}`)
  const trusted = new Map<string, DevicePublicKey>()
  const endpoint = new PeerEndpoint(identity, id => trusted.get(id), (_peer, data) => {
    const text = Buffer.from(data).toString('utf8')
    console.log(`RECEIVED: ${text}`)
    if (!text.startsWith('echo:')) {
      void endpoint.send(_peer, Buffer.from(`echo:${text}`, 'utf8')).catch(error => console.error(`ECHO FAILED: ${String(error)}`))
    }
  })
  await endpoint.listen(0, '0.0.0.0')
  const accepted = createAccept(invite, identity, { ttlMs: 10 * 60_000, candidates: localCandidates(endpoint.port) })
  console.log(`ACCEPT: ${accepted.token}`)
  console.log(`CODE: ${accepted.code}`)
  await ask('Paste the listener ACCEPT token there and press Enter here after the listener trusts you:')
  trusted.set(invite.id, publicKeyOf(invite))
  await endpoint.connect(publicKeyOf(invite), [{ host, port }], 30_000)
  console.log('CONNECTED')
  await new Promise(resolve => setTimeout(resolve, 8_000))
  endpoint.dispose()
}

const argv = process.argv.slice(2)
const command = argv[0]
const args = parseArgs(argv.slice(1))
try {
  if (command === 'listen') await listen(args)
  else if (command === 'connect') await connect(args)
  else throw new Error('usage: network-probe.ts <listen|connect> ...')
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

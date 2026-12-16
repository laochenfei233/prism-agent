import { describe, expect, it } from 'vitest'
import { generateIdentity, publicKeyOf } from '../src/identity.ts'
import { PeerEndpoint, type PeerSocket } from '../src/transport.ts'

interface Address { readonly address: string; readonly port: number }

/** A user-space NAT with optional static port forwarding and port-restricted outbound mappings. */
class SimulatedNat {
  readonly mappings = new Map<number, { socket: VirtualSocket; allowed: Set<string> }>()
  readonly sockets = new Map<number, VirtualSocket>()
  nextPublicPort = 41000

  constructor(
    readonly network: VirtualNetwork,
    readonly privateHost: string,
    readonly publicHost: string,
    readonly staticForward?: { readonly publicPort: number; readonly privatePort: number },
  ) {}

  socket(): VirtualSocket {
    return new VirtualSocket(this)
  }

  register(socket: VirtualSocket, port: number): void {
    this.sockets.set(port, socket)
    if (this.staticForward?.privatePort === port) {
      this.mappings.set(this.staticForward.publicPort, { socket, allowed: new Set() })
    }
  }

  outbound(socket: VirtualSocket, data: Buffer, destination: { readonly host: string; readonly port: number }): void {
    if (this.network.blocked) return
    let publicPort: number | undefined
    let mapping: { socket: VirtualSocket; allowed: Set<string> } | undefined
    for (const [port, candidate] of this.mappings) {
      if (candidate.socket === socket) { publicPort = port; mapping = candidate; break }
    }
    if (mapping === undefined || publicPort === undefined) {
      publicPort = this.nextPublicPort++
      mapping = { socket, allowed: new Set() }
      this.mappings.set(publicPort, mapping)
    }
    // A port-restricted NAT lets a reply in only after the private host has
    // sent to that exact external address.
    mapping.allowed.add(`${destination.host}:${destination.port}`)
    this.network.deliver({ address: this.publicHost, port: publicPort }, destination, data)
  }

  inbound(source: Address, publicPort: number, data: Buffer): void {
    if (this.network.blocked) return
    const mapping = this.mappings.get(publicPort)
    if (mapping === undefined) return
    const staticPort = this.staticForward?.publicPort === publicPort
    if (!staticPort && !mapping.allowed.has(`${source.address}:${source.port}`)) return
    mapping.socket.receive(source, data)
  }
}

class VirtualNetwork {
  blocked = false
  readonly nats: SimulatedNat[] = []

  add(nat: SimulatedNat): void { this.nats.push(nat) }

  deliver(source: Address, destination: { readonly host: string; readonly port: number }, data: Buffer): void {
    const target = this.nats.find(nat => nat.publicHost === destination.host)
    if (target === undefined) return
    target.inbound(source, destination.port, data)
  }
}

class VirtualSocket implements PeerSocket {
  port = 0
  #listener: ((message: Buffer, remote: Address) => void) | undefined

  constructor(private readonly nat: SimulatedNat) {}

  onMessage(listener: (message: Buffer, remote: Address) => void): void { this.#listener = listener }
  onError(): void {}

  async bind(port: number): Promise<number> {
    this.port = port === 0 ? 42000 + this.nat.network.nats.length * 1000 + this.nat.mappings.size : port
    this.nat.register(this, this.port)
    return this.port
  }

  send(data: Buffer, port: number, host: string): void {
    this.nat.outbound(this, data, { host, port })
  }

  close(): void {}

  receive(source: Address, data: Buffer): void {
    this.#listener?.(data, source)
  }
}

describe('simulated NAT traversal', () => {
  it('punches out from a dynamic NAT to a manually mapped peer and exchanges messages', async () => {
    const network = new VirtualNetwork()
    const aNat = new SimulatedNat(network, '10.0.0.1', '198.51.100.1')
    const bNat = new SimulatedNat(network, '10.0.0.2', '198.51.100.2', { publicPort: 40000, privatePort: 5000 })
    network.add(aNat)
    network.add(bNat)
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const receivedByB: Buffer[] = []
    const receivedByA: Buffer[] = []
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, (_id, data) => receivedByA.push(Buffer.from(data)), undefined, { createSocket: () => aNat.socket() })
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, (_id, data) => receivedByB.push(Buffer.from(data)), undefined, { createSocket: () => bNat.socket() })
    await aEndpoint.listen(0, '10.0.0.1')
    await bEndpoint.listen(5000, '10.0.0.2')
    await aEndpoint.connect(publicKeyOf(b), [{ host: '198.51.100.2', port: 40000 }], 2_000)
    expect(aEndpoint.isConnected(b.id)).toBe(true)
    await aEndpoint.send(b.id, Buffer.from('through-nat'))
    await waitFor(() => receivedByB.length === 1)
    expect(Buffer.from(receivedByB[0]!).toString()).toBe('through-nat')
    await bEndpoint.send(a.id, Buffer.from('reply'))
    await waitFor(() => receivedByA.length === 1)
    expect(Buffer.from(receivedByA[0]!).toString()).toBe('reply')
    aEndpoint.dispose()
    bEndpoint.dispose()
  })

  it('fails when the destination has no reachable mapping or UDP is blocked', async () => {
    const network = new VirtualNetwork()
    const aNat = new SimulatedNat(network, '10.0.0.1', '198.51.100.1')
    const bNat = new SimulatedNat(network, '10.0.0.2', '198.51.100.2')
    network.add(aNat)
    network.add(bNat)
    const a = generateIdentity('A')
    const b = generateIdentity('B')
    const aEndpoint = new PeerEndpoint(a, id => id === b.id ? publicKeyOf(b) : undefined, () => undefined, undefined, { createSocket: () => aNat.socket() })
    const bEndpoint = new PeerEndpoint(b, id => id === a.id ? publicKeyOf(a) : undefined, () => undefined, undefined, { createSocket: () => bNat.socket() })
    await aEndpoint.listen(0, '10.0.0.1')
    await bEndpoint.listen(5001, '10.0.0.2')
    await expect(aEndpoint.connect(publicKeyOf(b), [{ host: '198.51.100.2', port: 40001 }], 300)).rejects.toThrow(/handshake/)
    network.blocked = true
    await expect(aEndpoint.connect(publicKeyOf(b), [{ host: '198.51.100.2', port: 40000 }], 300)).rejects.toThrow(/handshake/)
    aEndpoint.dispose()
    bEndpoint.dispose()
  })
})

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

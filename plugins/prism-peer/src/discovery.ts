/** LAN-only presence discovery over a fixed UDP multicast group. */
import { createSocket, type Socket } from 'node:dgram'
import type { DeviceIdentity } from './types.ts'

/** Fixed multicast group and port; no external discovery service is contacted. */
export const DISCOVERY_GROUP = '239.255.77.88'
export const DISCOVERY_PORT = 47_653

/** Presence record announced on the local network. */
export interface Presence {
  readonly v: 1
  readonly kind: 'announce' | 'bye'
  readonly id: string
  readonly name: string
  readonly port: number
  readonly seenAt: number
}

/** A device currently visible on the local network. */
export interface DiscoveredDevice {
  readonly id: string
  readonly name: string
  readonly host: string
  readonly port: number
  readonly seenAt: number
}

/** Decode a discovery datagram, rejecting malformed or oversized records. */
export function parsePresence(raw: Buffer, host: string, now = Date.now()): Presence & { host: string } | undefined {
  if (raw.byteLength > 1024) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (record.v !== 1 || (record.kind !== 'announce' && record.kind !== 'bye')) return undefined
  if (typeof record.id !== 'string' || record.id.length < 16 || record.id.length > 128) return undefined
  if (typeof record.name !== 'string' || record.name.length === 0 || record.name.length > 80) return undefined
  if (typeof record.port !== 'number' || !Number.isInteger(record.port) || record.port < 1 || record.port > 65535) return undefined
  return { v: 1, kind: record.kind, id: record.id, name: record.name, port: record.port, seenAt: now, host }
}

/** Encode a presence announcement. */
export function encodePresence(identity: DeviceIdentity, port: number, kind: 'announce' | 'bye' = 'announce'): Buffer {
  return Buffer.from(JSON.stringify({ v: 1, kind, id: identity.id, name: identity.name, port }), 'utf8')
}

/** UDP multicast discovery with periodic announcements and expiry. */
export class DiscoveryService {
  #socket: Socket | undefined
  #devices = new Map<string, DiscoveredDevice>()
  #timer: ReturnType<typeof setInterval> | undefined
  #sweep: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly identity: DeviceIdentity,
    private readonly endpointPort: number,
    private readonly onDevice: (device: DiscoveredDevice) => void,
    private readonly group = DISCOVERY_GROUP,
    private readonly port = DISCOVERY_PORT,
  ) {}

  /** Start receiving and announcing presence. */
  async start(): Promise<void> {
    if (this.#socket !== undefined) return
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    socket.on('message', (message, remote) => this.#handle(message, remote.address))
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(this.port, '0.0.0.0', () => {
        socket.off('error', reject)
        resolve()
      })
    })
    try {
      socket.addMembership(this.group)
      socket.setMulticastLoopback(true)
    } catch {
      socket.close()
      throw new Error('prism-peer: local multicast discovery is unavailable')
    }
    this.#socket = socket
    const announcement = encodePresence(this.identity, this.endpointPort, 'announce')
    socket.send(announcement, this.port, this.group)
    this.#timer = setInterval(() => socket.send(announcement, this.port, this.group), 5_000)
    this.#sweep = setInterval(() => {
      const cutoff = Date.now() - 15_000
      for (const [id, device] of this.#devices) if (device.seenAt < cutoff) this.#devices.delete(id)
    }, 5_000)
  }

  /** Visible devices, newest first. */
  devices(): readonly DiscoveredDevice[] {
    return [...this.#devices.values()].sort((left, right) => right.seenAt - left.seenAt)
  }

  /** Stop announcing and release the socket. */
  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    if (this.#sweep !== undefined) clearInterval(this.#sweep)
    this.#timer = undefined
    this.#sweep = undefined
    const socket = this.#socket
    this.#socket = undefined
    this.#devices.clear()
    if (socket === undefined) return
    socket.send(encodePresence(this.identity, this.endpointPort, 'bye'), this.port, this.group, () => socket.close())
  }

  #handle(raw: Buffer, host: string): void {
    const presence = parsePresence(raw, host)
    if (presence === undefined || presence.id === this.identity.id) return
    if (presence.kind === 'bye') {
      this.#devices.delete(presence.id)
      return
    }
    const device: DiscoveredDevice = {
      id: presence.id, name: presence.name, host: presence.host, port: presence.port, seenAt: presence.seenAt,
    }
    this.#devices.set(device.id, device)
    this.onDevice(device)
  }
}

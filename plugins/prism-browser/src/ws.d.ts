/** Minimal `ws` module declarations for Host typechecking against `ws@8`. */
declare module 'ws' {
  import type { EventEmitter } from 'node:events'
  import type { IncomingMessage } from 'node:http'
  import type { Duplex } from 'node:stream'

  export type RawData = Buffer | ArrayBuffer | Buffer[]

  export class WebSocket extends EventEmitter {
    static readonly CONNECTING: 0
    static readonly OPEN: 1
    static readonly CLOSING: 2
    static readonly CLOSED: 3

    readonly readyState: number

    constructor(address: string | URL, options?: {
      headers?: Record<string, string>
    })

    send(data: string | Buffer, cb?: (err?: Error) => void): void
    close(code?: number, data?: string | Buffer): void
    terminate(): void
  }

  export class WebSocketServer extends EventEmitter {
    readonly clients: Set<WebSocket>

    constructor(options: {
      noServer: true
      maxPayload?: number
    })

    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      upgradeHead: Buffer,
      callback: (client: WebSocket, request: IncomingMessage) => void,
    ): void

    close(cb?: (err?: Error) => void): void
  }
}

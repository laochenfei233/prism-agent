/**
 * The Pocket page's two sign-in modes: which URL the QR encodes, and when an
 * issued ticket is still worth showing.
 *
 * Spec: docs/compose/specs/pocket-dual-login.md S2.4
 */
import { describe, expect, it } from 'vitest'
import { qrTargetOf, readLoginTicket, ticketFor, type KeyedTicket, type LoginTicket } from '../../src/client/login-mode.ts'
import type { PocketPhoneAccess } from '../../src/types.ts'

const NOW = 1_000_000
const ORIGIN = 'http://192.0.2.10:38081'
const PHONE: PocketPhoneAccess = { trusted: true, accessUrl: `${ORIGIN}/pocket-pair`, url: `${ORIGIN}/?token=launch` }
const LIVE: LoginTicket = { url: `${ORIGIN}/?token=once`, expiresAt: NOW + 60_000 }

describe('readLoginTicket', () => {
  it('turns the route body into a ticket with an absolute expiry', () => {
    expect(readLoginTicket({ url: LIVE.url, expiresInMs: 120_000 }, NOW)).toEqual({ url: LIVE.url, expiresAt: NOW + 120_000 })
  })

  it('reads a malformed body as no ticket', () => {
    expect(readLoginTicket({ url: LIVE.url, expiresInMs: 0 }, NOW)).toBeUndefined()
    expect(readLoginTicket({ url: '', expiresInMs: 120_000 }, NOW)).toBeUndefined()
    expect(readLoginTicket('ticket', NOW)).toBeUndefined()
  })
})

describe('ticketFor', () => {
  it('returns the ticket only under the address and mode key it was minted for', () => {
    const keyed: KeyedTicket = { key: 'qr|lan|', ticket: LIVE }
    expect(ticketFor(keyed, 'qr|lan|')).toBe(LIVE)
    expect(ticketFor(keyed, 'qr|tailscale|')).toBeNull()
    expect(ticketFor(null, 'qr|lan|')).toBeNull()
  })
})

describe('qrTargetOf', () => {
  it('encodes the ticket in QR login mode while it can still be exchanged', () => {
    expect(qrTargetOf('qr', LIVE, PHONE, NOW)).toBe(LIVE.url)
  })

  it('withholds an expired or missing ticket', () => {
    expect(qrTargetOf('qr', LIVE, PHONE, LIVE.expiresAt)).toBeUndefined()
    expect(qrTargetOf('qr', null, PHONE, NOW)).toBeUndefined()
  })

  it('encodes the pairing page in pairing-code mode, with the login link for a host without the page', () => {
    expect(qrTargetOf('pairing', LIVE, PHONE, NOW)).toBe(PHONE.accessUrl)
    expect(qrTargetOf('pairing', null, { trusted: true, url: `${ORIGIN}/?token=launch` }, NOW)).toBe(PHONE.url)
  })
})

/**
 * The Pocket page's two ways to sign a phone in: a QR that carries a
 * single-use login ticket, or the pairing page whose request the owner
 * approves on this page.
 *
 * @module @prism/prism-pocket/client/login-mode
 */

import type { PocketPhoneAccess } from '../types.ts'
import { numberOr, objectOf, stringOf } from './wire.ts'

/** How the page signs a phone in: directly through a ticket QR, or through an approved pairing request. */
export type LoginMode = 'qr' | 'pairing'

/** One QR-login ticket with its expiry as an absolute time, so the page can withhold an expired code. */
export interface LoginTicket {
  readonly url: string
  readonly expiresAt: number
}

/** A ticket together with the address and mode key it was minted for, so a changed address never paints the old code for a frame. */
export interface KeyedTicket {
  readonly key: string
  readonly ticket: LoginTicket
}

/**
 * The ticket when it belongs to the current key.
 * @param ticket - the stored keyed ticket, if any.
 * @param key - the key of the address and mode now on screen.
 * @returns the ticket for that key, else null.
 */
export function ticketFor(ticket: KeyedTicket | null, key: string): LoginTicket | null {
  return ticket !== null && ticket.key === key ? ticket.ticket : null
}

/**
 * Narrow the ticket route's body.
 * @param value - the JSON body of `POST /api/pocket/qr`.
 * @param now - the time the response arrived; defaults to the wall clock.
 * @returns the ticket, or undefined for a malformed body.
 */
export function readLoginTicket(value: unknown, now: number = Date.now()): LoginTicket | undefined {
  const record = objectOf(value)
  const url = stringOf(record?.url)
  const expiresInMs = numberOr(record?.expiresInMs, 0)
  return url === undefined || expiresInMs <= 0 ? undefined : { url, expiresAt: now + expiresInMs }
}

/**
 * The URL the QR encodes in the selected mode.
 * @param mode - the page's sign-in mode.
 * @param ticket - the issued QR-login ticket, when the page holds one.
 * @param phone - the phone access the status reported.
 * @param now - the wall clock, compared against the ticket's expiry.
 * @returns the ticket URL while it can still be exchanged, else the pairing
 * page; undefined withholds the QR.
 */
export function qrTargetOf(mode: LoginMode, ticket: LoginTicket | null, phone: PocketPhoneAccess, now: number): string | undefined {
  if (mode === 'pairing') return phone.accessUrl ?? phone.url
  return ticket !== null && now < ticket.expiresAt ? ticket.url : undefined
}

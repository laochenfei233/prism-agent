/** Shared wire and storage types for Prism Peer. */

/** A network address offered during pairing. */
export interface PeerCandidate {
  /** IPv4, IPv6, or hostname. */
  readonly host: string
  /** UDP port. */
  readonly port: number
}

/** Public identity of one desktop device. */
export interface DevicePublicKey {
  /** Fingerprint of the Ed25519 public key. */
  readonly id: string
  /** Display name chosen by the device owner. */
  readonly name: string
  /** Base64url DER SPKI Ed25519 public key. */
  readonly signingKey: string
  /** Base64url DER SPKI X25519 public key. */
  readonly encryptionKey: string
}

/** Secret identity stored on the local device. */
export interface DeviceIdentity extends DevicePublicKey {
  /** Base64url DER PKCS8 Ed25519 private key. */
  readonly signingSecret: string
  /** Base64url DER PKCS8 X25519 private key. */
  readonly encryptionSecret: string
}

/** Permission a remote device holds on this host. */
export type PeerPermission = 'observe' | 'control'

/** Trusted remote device record. */
export interface TrustedDevice {
  readonly key: DevicePublicKey
  readonly permission: PeerPermission
  readonly pairedAt: string
}

/** Signed invitation exported as text. */
export interface InvitePayload extends DevicePublicKey {
  readonly v: 1
  readonly kind: 'invite'
  readonly nonce: string
  readonly exp: number
  readonly candidates: readonly PeerCandidate[]
}

/** Signed acceptance of an invitation. */
export interface AcceptPayload extends DevicePublicKey {
  readonly v: 1
  readonly kind: 'accept'
  readonly nonce: string
  readonly exp: number
  readonly inviter: string
  readonly inviteNonce: string
  readonly candidates: readonly PeerCandidate[]
}

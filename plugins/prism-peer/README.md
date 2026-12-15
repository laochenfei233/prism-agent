# @prism/prism-peer

Decentralized desktop-to-desktop links for Prism Peer. The Host half owns the device identity, LAN discovery, pairing, trust records, and authenticated UDP links. It uses Node.js built-ins only and contacts no server.

## Status

This is the first Host-side slice of the [Prism Peer design](../../../docs/compose/specs/prism-peer.md). It implements the protocol foundation: identity persistence, signed invitations, pairing codes, observe/control records, LAN multicast discovery, encrypted UDP transport with fragmentation, acknowledgements, and replay rejection. Routing DSH sessions and files over these links and the desktop device switcher are not implemented yet.

## Configuration

The bundle row is disabled by default. Enable it with:

```yaml
- override:
    id: prism-peer
    enabled: true
    config:
      enabled: true
      name: My desktop
```

- `enabled` starts the UDP endpoint and discovery.
- `name` is the display name announced on the LAN.
- `port` is the UDP port; `0` selects an ephemeral port.
- `discovery` toggles LAN multicast discovery.

Local management uses the authenticated `/api` channel:

- `GET /api/peer/status`
- `GET /api/peer/discovered`
- `POST /api/peer/invite` with `{ ttlSeconds?, candidates? }`
- `POST /api/peer/accept` with `{ inviteToken, candidates? }`
- `POST /api/peer/confirm` with `{ pairingId, code }`
- `POST /api/peer/complete` with `{ inviteToken, acceptToken, code }`
- `POST /api/peer/permission` with `{ id, permission }`
- `POST /api/peer/revoke` with `{ id }`

## Transport

The endpoint speaks to candidates supplied in the invitation and acceptance; it does not run STUN, TURN, discovery servers, or port mapping. Before carrying data it proves both devices hold their pinned Ed25519 keys and derives a per-session X25519 shared key. Frames use AES-256-GCM with a counter window that rejects replays. Application messages are split into 1000-byte chunks, acknowledged, and de-duplicated by message id.

The implementation currently supports IPv4 UDP only. It has no DSH gateway bridge, so a connected peer cannot yet read or drive another device's sessions. Identity files live under the Prism home at `prism-peer/identity.json` with owner-only permissions; the system keychain is not wired yet.

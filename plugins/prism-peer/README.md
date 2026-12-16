# @prism/prism-peer

Decentralized desktop-to-desktop links for Prism Peer. The Host half owns the device identity, LAN discovery, pairing, trust records, authenticated UDP links, and permission-gated DSH routing. The browser half adds a sidebar device switcher that opens the existing Prism client UI in a same-origin viewer overlay.

## Status

This is the T2/T3/T4 vertical slice of the [Prism Peer design](../../../docs/compose/specs/prism-peer.md): pairing and trust, LAN discovery, encrypted UDP framing with heartbeats and bounded reconnect, remote session summaries and prompting with task jump, live Gateway streams, storage-isolated remote viewing with a persistent target badge, and a device switcher. Full NAT traversal validation on real machines, device-wide file/terminal routes, event cursor replay, and an in-place (non-iframe) workspace switch remain open.

## Configuration

The bundle row is disabled by default. Enabling the row starts the endpoint and viewer injection:

```yaml
- override:
    id: prism-peer
    enabled: true
    config:
      enabled: true
      name: My desktop
```

- `enabled` starts the UDP endpoint, LAN discovery, and the `/api/peer/*` routes.
- `name` is the display name announced on the LAN.
- `port` is the UDP port; `0` selects an ephemeral port.
- `discovery` toggles LAN multicast discovery.
- `heartbeatMs` is the authenticated heartbeat interval (default 15000, range 100..3600000); a peer with no authenticated traffic for three intervals (checked on the heartbeat tick) is dropped, its in-flight work fails as an unknown outcome, and saved candidate addresses are retried with bounded backoff.

The sidebar action is registered by the plugin's browser half; its dialog includes invitation creation, acceptance, code confirmation, permission changes, revocation, manual candidate connection, nearby devices, per-device running/total/pending-approval counts and recent sessions. Clicking a session opens the remote viewer and asks it to select that session. The viewer page is the ordinary Prism index with `?prism-peer=<device-id>`; its injected carrier installs `__DSH_TRANSPORT__` before the app boots, isolates `localStorage`/`sessionStorage` under `prism-peer:<device>:` keys, and shows a fixed badge naming the remote device or its disconnect state and last update time. Closing the iframe returns to the untouched local UI; each opened remote stays mounted but hidden so returning to it keeps its in-page draft state.

## Host routes

Local management uses the authenticated `/api` channel:

- `GET /api/peer/status` — identity, port, paired devices, connection flags, discovered devices
- `GET /api/peer/discovered`
- `POST /api/peer/invite` with `{ ttlSeconds?, candidates? }`
- `POST /api/peer/accept` with `{ inviteToken, candidates? }`
- `POST /api/peer/confirm` with `{ pairingId, code }`
- `POST /api/peer/complete` with `{ inviteToken, acceptToken, code }`
- `POST /api/peer/connect` with `{ id, candidates }` — connect to an already trusted device using supplied host/port candidates for cross-network hole punching; omitted candidates use a discovered address
- `POST /api/peer/summary` with `{ id }` — forward a canonical `session/list` RPC and return `{ id, total, running, pending, sessions: [{ sessionId, title?, running, updatedAt, cwd? }] }`; blank Sessions and subagent children are excluded, pending approvals are counted from live Sessions via `session/state`, each forwarded RPC times out after 5 seconds, remote refusals keep their message, and failures never fall back to the local Host
- `POST /api/peer/permission` with `{ id, permission }`
- `POST /api/peer/revoke` with `{ id }`
- `POST /api/peer/forward` with `{ deviceId, path, method, headers, body }` — same-origin viewer unary RPC forwarder; returns the remote Response (status, headers, body) directly, and the remote Host checks the sender's paired permission before dispatch
- `POST /api/peer/stream` with `{ deviceId, op: "open" | "next" | "cancel", streamId, endpoint?, payload? }` — viewer Gateway stream carrier

## Viewer routing

The viewer carrier returns the `/api/peer/forward` Response directly and never wraps it in a second JSON envelope. The remote Host creates a Peer for each accepted request and dispatches unary calls through `connection.createSharedFetchHandler('/api')`; stream requests use the Gateway `wireStream.open` dispatcher. The sender's trusted record decides the role: `observe` may read session state and follow events; `control` additionally allows `session/prompt`, `session/cancel`, and `$events/result` interactions. Unknown or unpaired senders, non-allowlisted endpoints, and write actions from observe-only devices are rejected on the remote Host. Exact local routes such as `/api/peer/*` are not reachable through the forwarding path.

Observe-only viewers do not receive interactive waterfall frames; the Host answers them `next` on the viewer's behalf so their subscription cannot hold up the remote Agent. Control viewers receive waterfall frames and can answer them through the same event stream.

The target badge polls `/api/peer/status` inside the viewer page; while the device is disconnected the local Host rejects forwarded writes and the badge shows the last connected time. Task jump uses a `prism-peer:open-session` message from the device panel to the viewer page, with `?prism-peer-session=<id>` as the direct-open equivalent.

## Known limitations

- IPv4 UDP only; no IPv6, STUN, TURN, relay, or automatic port mapping.
- The same-origin viewer is an iframe overlay, not a full in-place workspace switch. It preserves mounted views and draft state per device and isolates browser storage, but does not merge the remote device into the local sidebar conversation list.
- The Gateway stream carrier ignores the Client uplink; streams requiring uplink are not supported.
- Binary direct-fetch bodies are decoded as text rather than preserved as bytes; connection JSON RPC, session listing, prompting, and event subscriptions are supported.
- Event cursors are not replayed after reconnect; the client resubscribes and rebuilds its baseline from the remote Host instead.
- File, terminal, credential, plugin management, and arbitrary Gateway endpoints are not in the allowlist; remote file and terminal routes remain open.
- The remote Host uses an owner Peer after its own endpoint and permission checks; Gateway's general remote-access policy is not the enforcement point for this plugin.
- Device keys use an owner-readable JSON file under `prism-peer/identity.json`, not the system keychain.

## Two-machine probe

This development probe is not a packaged application entry point. Run it on two machines from `plugins/prism-peer` with Node's tsx available:

```sh
# Machine A (listener)
tsx scripts/network-probe.ts listen --port 47654

# Machine B (initiator), after copying A's INVITE token
# use A's LAN/public IPv4 and UDP port as --host/--port
tsx scripts/network-probe.ts connect --host <A-address> --port 47654 --invite <INVITE-token>
```

Copy B's ACCEPT token into A's prompt. Both sides print the same six-digit CODE; confirm it and press Enter on both. A sends `ping`, B replies `echo:ping`. For cross-network tests pass A's manually mapped public address and port as `--host/--port`; no STUN/TURN is used. On one machine, both processes were verified through invite/accept, matching codes, handshake and echo over loopback. The test suite also runs a user-space two-NAT simulation with port-restricted outbound mappings and one manual static mapping, plus missing-mapping and UDP-blocked failures; a true two-machine NAT test has not been run in this environment.

Local verification was also run with two separate DSH Web profiles (`DSH_HOME` A/B, ports 39081/39082) loading this plugin: the browser flow completed invite → accept → matching code → confirm/complete, connected through LAN discovery (and reconnected after both Hosts restarted), listed remote session summaries, opened the remote viewer with the target badge, and jumped directly to a remote session via `?prism-peer=&prism-peer-session=`. The same run caught and fixed three integration defects: paired devices lacked top-level `id`/`name` in `/api/peer/status` so the panel crashed after pairing, the summary RPC needed the Gateway `{ args: { _request: {} } }` envelope, and the viewer carrier expected a JSON body while `/api/peer/forward` returns the remote Response directly.

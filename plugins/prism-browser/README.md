# @prism/prism-browser

English | [中文](README.zh.md)

Control tabs in your everyday Chrome, Edge, or Arc browser from Prism Agent over a local loopback WebSocket bridge — preserving existing login sessions while isolating controlled tabs per Agent Session.

## Architecture

- **Out-of-tree Cordis plugin (`plugins/prism-browser/`)**: mounts the loopback WebSocket bridge on `dsh-host-webserver` (`/prism-browser/ws`), persists a 256-bit pairing token (`$DSH_HOME/prism-browser/token`, mode `0600`), exposes 11 native `browser_*` tools directly on `ctx.tools`, admits screenshots through `ctx.attachments`, injects browser workflow guidance on `ctx.systemPrompt`, and registers a Settings page (`settings.section`, id `prism-browser`).
- **Settings page** mirrors the WorkBuddy install-and-detect experience: a **Let Prism control your browser** toggle (persisted at `$DSH_HOME/prism-browser/prefs.json`; live-enables/disables the 11 tools + guidance for new model steps), detected Chromium browsers (Chrome, Edge, QQ, Brave, Vivaldi, Arc, Chromium) with one-click **Open extensions page** (launches the browser and copies its `chrome://extensions`-style address), a fallback **Open extension folder** action, the masked/revealable pairing URL with copy & token rotation, and manual install steps.
- **Chrome MV3 extension (`extension/`)**: connects directly to the Prism Host WebSocket using the pairing URL saved in `chrome.storage.local`. Requires zero Rust binaries, zero Native Messaging OS registry/manifest files, and zero MCP subprocesses.
- **Session isolation and safety**:
  - Upgrade requests on `/prism-browser/ws` require a loopback `Host`, absent or `chrome-extension://<32 a-p>` `Origin`, and constant-time pairing token verification (`403` on bad Host/Origin, `401` on invalid token).
  - Only `http://` and `https://` tabs are controllable; `user.openTabs` exposes origin and title only until explicitly claimed (`browser_claim` verifies `tab_id`, `generation`, `origin`, and `title`).
  - Controlled tabs join a blue `Prism` tab group and display a closed Shadow DOM border and click cursor animation. Clicking **Cancel** on Chrome's debugging infobar (`canceled_by_user`) immediately revokes that tab's lease and clears all visual markers.
  - `browser_dom` redacts `value` on password, email, phone/tel, OTP/2FA, username, and file inputs, and invalidates cached `node_id` references after mutating actions or navigation.

## Native Tools (11)

| Tool | Purpose |
|---|---|
| `browser_tabs` | List Session-owned tabs (`mode: "owned"`) or claimable user tabs (`mode: "user"`, origin + title only) |
| `browser_open` | Open a new agent-controlled HTTP(S) tab |
| `browser_claim` | Explicitly claim an observed user tab by `tab_id` and `generation` |
| `browser_navigate` | `goto`, `back`, `forward`, `reload`, or `focus` a controlled tab |
| `browser_dom` | Capture visible interactive DOM snapshot (open Shadow DOM + iframes, sensitive values redacted) |
| `browser_click` | Click or double-click by `node_id` (trusted CDP mouse events across iframes) or `(x, y)` |
| `browser_type` | Insert text via CDP `Input.insertText` (optional click `node_id`, `clear`, `submit`) |
| `browser_keypress` | Send a key or combination (`Enter`, `Escape`, `Tab`, `Cmd+A`, etc.) |
| `browser_scroll` | Scroll viewport, a `node_id`, or at `(x, y)` |
| `browser_screenshot` | Capture JPEG/PNG screenshot scaled to max 2000px and admit via `ctx.attachments` on vision models |
| `browser_close` | Close one controlled tab or finalize all Session leases (`finalize: true`, optional `keep`) |

## Build and Setup

1. Build the plugin and extension bundles:

```sh
pnpm --dir plugins/prism-browser run build
```

2. Mount the plugin in your Prism profile (or pass `--patch plugins/prism-browser/cordis.patch.yml` to `dsh web`).
3. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select `plugins/prism-browser/extension/`.
4. In Prism Web/Desktop, open **Settings -> Browser extension**, copy the **Pairing URL**, paste it into the Prism Browser toolbar popup, and click **Save & connect**.

## Verification

```sh
pnpm --dir plugins/prism-browser run build
pnpm --dir plugins/prism-browser run typecheck
pnpm --dir plugins/prism-browser run test
```

## Known Limitations

- Single connected browser extension per Prism Host instance (a newer authenticated connection replaces the previous socket cleanly; simultaneous multi-browser routing is deferred).
- When the Desktop app binds a different port on restart or after rotating the pairing token, paste the updated pairing URL from Settings into the extension popup.
- Automated tests verify the protocol, auth fence, extension lease manager, DOM redaction, and real Cordis stack; end-to-end verification in a live Chrome window follows the manual setup steps above.

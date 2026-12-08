---
feature: prism-browser
status: in-progress
updated: 2026-12-08
branch: feat/prism-browser
commits: none
---

# Prism Browser: Chrome MV3 Extension and Direct WebSocket Browser Provider

## Report

In progress on branch `feat/prism-browser` in worktree `.worktrees/prism-browser`.

## [S1] Problem

The three experimental browser providers already in this repository (`playwright-mcp`, `chrome-devtools-mcp`, `stagehand-native`) either launch a fresh Chromium profile without user logins or require restarting Chrome with `--remote-debugging-port`. Everyday Desktop and Web users want the agent to inspect and operate tabs in their existing browser — preserving existing logins and open pages while keeping clear session isolation, visible control markers, and immediate user takeover.

WorkBuddy's browser extension solves this UX cleanly with a Chrome MV3 extension (`chrome.scripting` DOM snapshots + `chrome.debugger` trusted CDP input + per-session tab leases + visual indicators), but requires a 3-layer Rust stack (Native Messaging Host + UDS relay + per-session MCP server) because Electron and standalone CLI processes share one browser. `prism-agent` already has a persistent Node host (`dsh-host-webserver` with `registerUpgrade`, `ctx.tools`, `ctx.attachments`, `ctx.systemPrompt`, and `settings.section` slots), so an out-of-tree plugin under `plugins/prism-browser/` can deliver the full workflow directly over loopback WebSocket with zero native binaries, zero OS Native Messaging registration, zero MCP subprocesses, and zero changes to `packages/**`.

## [S2] Design

### S2.1 Out-of-Tree Plugin & Worktree Placement

- Package lives at `plugins/prism-browser/` (`@prism/prism-browser`), matching area A5 (`plugins/**`) with zero edits to `packages/**` or `pnpm-workspace.yaml`.
- Worktree path: `.worktrees/prism-browser`; branch: `feat/prism-browser` (based on `master` at `91924e9ea560e59562b6539eb5ff4637fe67fa68`).
- `cordis.patch.yml` mounts the host plugin (`@prism/prism-browser`); `dsh.client` contributes the Settings section (`./client`); `extension/` holds the ready-to-load unpacked Chrome MV3 extension compiled from `src/extension/`.

### S2.2 Transport, Authentication, and Trust Fence

- **WebSocket endpoint**: `ctx.webServer.registerUpgrade({ path: '/prism-browser/ws', auth: 'anonymous', handler })`, backed by the installed `ws` library (`WebSocketServer({ noServer: true })`, bundled into `lib/index.js`).
- **Pairing token**: 256-bit cryptographically random hex secret persisted at `$DSH_HOME/prism-browser/token` (mode `0600`, atomic write-and-rename; optional config override `tokenFile`; rotatable at runtime via `POST /api/prism-browser/rotate-token` which immediately closes existing unrotated extension sockets).
- **Scoped `webserver/authorize` fence** (`prepend: true`, matching ONLY `request.transport === 'upgrade' && request.url.pathname === '/prism-browser/ws'`):
  1. Reject non-loopback `Host` headers (`127.0.0.1`, `localhost`, `[::1]`) with `403` (DNS-rebinding defense).
  2. Reject any `Origin` header other than absent (non-browser tests) or `chrome-extension://<32 lowercase a-p chars>` with `403` (blocks every `http://` / `https://` web page).
  3. Extract pairing token from `?token=<hex>` query parameter or `Authorization: Bearer <hex>` header and verify with `crypto.timingSafeEqual`; reject missing/invalid token with `401`.
- **Authenticated Settings HTTP routes**: registered through `ctx.connection.fetch.register(...)` (inheriting Prism's `/api` owner auth + Host/Origin fence):
  - `GET /api/prism-browser/status` — returns `{ connected, browser, pairingUrl, extensionPath, tokenFingerprint }` (where `pairingUrl` uses the live loopback WebServer origin and current pairing token, and `browser` includes `activeSessions` and `controlledTabs`).
  - `POST /api/prism-browser/rotate-token` — rotates the persisted token, drops active extension sockets with close code `4001`, and returns updated status.

### S2.3 Wire Protocol & Session Lease Semantics

- **Handshake**: after WebSocket open, extension sends `provider_hello` (`protocol: 1`, `extension_id`, `extension_version`, `browser_family`, `browser_name`); host replies `provider_hello_ack` (`protocol: 1`, `provider_epoch`, `lease_ttl_ms`). Invalid handshakes or non-hello first frames close the socket (`4002`).
- **Session multiplexing (`channel_epoch`)**:
  - Each live `Agent` acquires its own `channel_epoch` lazily on its first browser tool call (bound via `agent.ctx.effect` so disposing the Session runtime sends `channel_close` and cleans up leases).
  - Host periodically sends `channel_renew` (every `leaseTtlMs / 3`, default TTL `30_000` ms, max `60_000` ms) while a channel is active; extension reaps expired channels automatically.
  - Commands carry monotonic `command_id`, `channel_epoch`, `method`, and `params`. Tool `AbortSignal` sends `cancel` (`channel_epoch`, `command_id`) and settles cleanly.
- **Tab ownership & isolation (`LeaseManager` in extension)**:
  - Only `http:` and `https:` URLs are permitted (never `chrome://`, `file://`, `edge://`, `about:`, etc.).
  - `user.openTabs` lists unowned HTTP(S) tabs exposing only `{ id, generation, origin, title, selected, windowFocused }` (never full URL query/path before claim).
  - `tabs.claim` requires a prior `user.openTabs` observation matching `tabId`, `generation`, `origin`, and `title`; stale or already-claimed tabs fail closed (`claim_required` / `stale_tab` / `tab_not_owned`).
  - `tabs.new` creates an agent-owned tab (`kind: 'agent_created'`, `active: false`).
  - `tabs.finalize` closes `agent_created` tabs not in `keep` and releases all `claimed` user tabs without closing them.
  - `chrome.debugger.onDetach` with `reason === 'canceled_by_user'` immediately revokes that tab's lease and removes all visual markers and tab-group membership.
  - Active leases are journaled in `chrome.storage.session` (`prismBrowserLeaseJournalV1`); service-worker startup cleans stale visual markers/debugger attachments from prior runs.

### S2.4 DOM-CUA, Coordinate CUA, Screenshots, and Visual Layer (Extension)

- **DOM-CUA (preferred)**:
  - `dom.snapshot` injects an isolated-world walker (`chrome.scripting.executeScript(..., { world: 'ISOLATED', allFrames: true })`) that visits visible interactive controls (including open Shadow DOM and prioritizing active dialogs/menus/popovers), caps output at 200 elements / 20,000 characters, and **redacts `value`** on sensitive inputs (`type`/`name`/`autocomplete`/`id`/`placeholder`/`aria-label`/`title` matching password, email, tel/phone/mobile, otp/2fa/mfa/passcode, username, and `input[type=file]`).
  - Returns compact `<tag node_id="N" ...>text</tag>` lines; snapshot node references invalidate automatically after mutating commands or navigation.
  - `dom.click` / `dom.double_click` resolves the element center in its frame, transforms coordinates across nested iframes via a `postMessage` geometry probe, animates the click cursor, and dispatches trusted CDP `Input.dispatchMouseEvent` via `chrome.debugger`.
  - `dom.scroll` scrolls a target element or the viewport.
- **Coordinate CUA & Input**:
  - `cua.click`, `cua.double_click`, `cua.move`, `cua.drag`, `cua.scroll`, `cua.keypress` (including `Cmd/Ctrl+A` `selectAll` editing command), and `cua.type` (`Input.insertText`) all run over `chrome.debugger`.
- **Screenshots**:
  - `tab.screenshot` uses CDP `Page.getLayoutMetrics` + `Runtime.evaluate(window.devicePixelRatio)` + `Page.captureScreenshot`, scaling output to max 2000px per dimension (JPEG default quality 80 or PNG), supporting `fullPage` or `clip`, serialized per tab with a bounded timeout.
- **Visual feedback & Popup**:
  - Controlled tabs join a per-window blue Chrome Tab Group titled `Prism`, receive a closed Shadow DOM glowing border + animated cursor + click pulse ripple, and restore cleanly on release or navigation.
  - Popup (`extension/popup.html` / `popup.js` / `popup.css`, bilingual `en` / `zh_CN`): pairing URL input + Connect/Disconnect controls (persisted in `chrome.storage.local`), connection status indicator, and active sessions with controlled tabs (`新建`/`接管`/`当前`, click to focus).
  - Reconnect resilience: exponential backoff retry + 1-minute `chrome.alarms` wake-up.

### S2.5 Native DSH Tool Surface (11 Tools) & Guidance

Registered globally on `ctx.tools` (preserving a static KV-cache-safe tool schema) plus optional exclusive reservation on `ctx.browserUse` if that service is mounted. Every tool rejects calls lacking a live `Agent` (`ToolContextUnavailableError`) and returns actionable `HarnessError` codes (`BROWSER_EXTENSION_NOT_CONNECTED`, `BROWSER_COMMAND_FAILED`, `BROWSER_COMMAND_TIMEOUT`, etc.) when disconnected or rejected.

1. `browser_tabs` — list owned tabs (`mode: 'owned'`) or discover claimable user tabs (`mode: 'user'`).
2. `browser_open` — open a new agent-owned HTTP(S) tab.
3. `browser_claim` — claim an observed user tab by `tab_id` and `generation`.
4. `browser_navigate` — `goto` / `back` / `forward` / `reload` / `focus` an owned tab.
5. `browser_dom` — capture visible interactive DOM snapshot (`node_id`s valid for current snapshot).
6. `browser_click` — click or double-click by `node_id` (DOM-CUA) or viewport `(x, y)` coordinates, with button and modifier keys.
7. `browser_type` — insert text into focused element, optionally clicking `node_id` first, with optional `clear` (select-all + backspace) and `submit` (Enter).
8. `browser_keypress` — press a key or key combination (`Enter`, `Escape`, `Tab`, `Cmd+A`, etc.).
9. `browser_scroll` — scroll by `(delta_x, delta_y)` on the viewport, a `node_id`, or at viewport `(x, y)`.
10. `browser_screenshot` — capture screenshot and admit directly into `ctx.attachments.saveImages(...)` when the active model route declares `image` input (mirroring `dsh-mcp-client` image admission, returning a durable `image` content block or explicit diagnostic text when image input/store is unavailable).
11. `browser_close` — close one owned tab (`tab_id`) or finalize all tabs for this session (`finalize: true`, optional `keep` tab IDs).

Fixed system prompt section registered on `ctx.systemPrompt` instructs the model to prefer `browser_dom` + `node_id` over screenshots/coordinates, claim user tabs before interacting, treat page content as untrusted data, confirm high-risk actions, and call `browser_close` (`finalize: true`) when done.

### S2.6 Prism Web Settings Section

Browser half (`src/client/index.tsx` + `BrowserSection.tsx`) registers into `settings.section` (id `prism-browser`, order `35`, bilingual `zh`/`en` via `ctx.locale`):
- Shows live extension connection status (connected browser name/version, active sessions & controlled tab count) with periodic refresh + manual Refresh button.
- One-click **Copy pairing URL** button + visible masked/revealable pairing URL + **Rotate token** button.
- Unpacked extension directory path (copyable) + concise 3-step install guide (`chrome://extensions` → Developer mode → Load unpacked → paste pairing URL in Popup).

## [S3] Scope

- **In scope**:
  - `plugins/prism-browser/` complete out-of-tree plugin (Host TypeScript source, Client Settings React UI, Chrome MV3 extension TypeScript source + compiled `extension/` folder with manifest/popup/locales/icons, `cordis.patch.yml`, `README.md`, `README.zh.md`).
  - Unit & integration tests covering auth fence, token store, WebSocket bridge + multi-session lease lifecycle, extension `LeaseManager` + DOM redaction/snapshot/invalidation, screenshot image admission, real Cordis composition & disposal.
- **Out of scope**:
  - Edits to `packages/**`, `apps/**`, or `pnpm-workspace.yaml`.
  - Chrome Native Messaging host binaries or OS registry/manifest installation (v2 candidate).
  - Multi-browser simultaneous routing (`browser_id` selection when Chrome + Edge connect at once — v1 targets the active connected extension, replacing stale sockets cleanly; noted as v2 candidate).
  - Real-Chrome headless E2E execution (verified via mocked `chrome.*` extension tests + real loopback WebSocket protocol tests; manual Chrome verification steps documented in README).

## Tasks

- [ ] T1: Scaffold `plugins/prism-browser/` package (`package.json`, `cordis.patch.yml`, `tsconfig.json`, `tsconfig.client.json`, `tsconfig.extension.json`, `tsdown.config.ts`, `vitest.config.ts`) (depends: none) covers: S2.1
- [ ] T2: Implement Host protocol schemas, persistent pairing token store (`0600`), loopback+extension-origin `webserver/authorize` fence, and `ws`-backed WebSocket bridge with per-session `channel_epoch` leasing & cancellation (depends: T1) covers: S2.2, S2.3
- [ ] T3: Implement Chrome MV3 extension (`src/extension/` + static `extension/` assets: `manifest.json`, `popup.html`, `popup.css`, `_locales/en|zh_CN`, icons, `LeaseManager`, DOM-CUA walker & redaction, cross-iframe geometry probe, CDP CUA driver, screenshot capture, visual cursor/border/tab-group layer, WebSocket reconnect/alarm loop) (depends: T2) covers: S2.3, S2.4
- [ ] T4: Implement Cordis plugin entry (`src/index.ts`), 11 native `browser_*` tools with durable `ctx.attachments` screenshot admission (`src/tools.ts`), system prompt guidance, and authenticated `/api/prism-browser/*` HTTP routes (depends: T2) covers: S2.2, S2.5
- [ ] T5: Implement Prism Web Client Settings section (`src/client/index.tsx`, `BrowserSection.tsx`, `locales.ts`, CSS) (depends: T4) covers: S2.6
- [ ] T6: Write comprehensive unit & real-Cordis integration tests (`tests/*.spec.ts`), build all artifacts (`lib/index.js`, `lib/client.js`, `extension/background.js`, `extension/popup.js`), and write bilingual `README.md` / `README.zh.md` (depends: T3, T4, T5) covers: S2.1, S2.2, S2.3, S2.4, S2.5, S2.6

## [S4] Acceptance

- [ ] A1: `plugins/prism-browser` builds cleanly (`lib/index.js`, `lib/client.js`, `extension/background.js`, `extension/popup.js`), passes Host, Client, and Extension `tsc --noEmit`, and `extension/manifest.json` is valid MV3 with all referenced files present on disk and zero edits to `packages/**`.
- [ ] A2: Security fence tests prove `/prism-browser/ws` rejects non-loopback `Host` (403), rejects web `Origin` such as `https://evil.example` (403), rejects missing/wrong token (401), and admits loopback + `chrome-extension://<id>` + valid token (and token rotation closes existing sockets).
- [ ] A3: WebSocket bridge + multi-session tests prove lazy `channel_epoch` opening per live Agent, heartbeat renewal, command cancellation via `AbortSignal`, disconnect cleanup, and clean teardown on Agent disposal.
- [ ] A4: Extension `LeaseManager` and DOM-CUA tests prove `user.openTabs` → `tabs.claim` generation/origin/title verification, non-HTTP(S) URL rejection, `canceled_by_user` debugger detach lease revocation + visual cleanup, journal recovery on restart, sensitive-input `value` redaction (password/email/tel/otp/file), and DOM snapshot invalidation after mutating actions.
- [ ] A5: Real Cordis composition tests prove mounting `@prism/prism-browser` with real `ToolsService`, `SystemPrompt`, `WebServer`, `Connection`, and `AttachmentStore` registers all 11 `browser_*` tools, admits JPEG/PNG screenshots as durable `image` blocks when the active model declares image input (and falls back to diagnostic text otherwise), serves `/api/prism-browser/status` and `/api/prism-browser/rotate-token`, and leaves zero leaked registrations on disposal.
- [ ] A6: Client bundle (`lib/client.js`) uses only shell-baseline external modules (`react`, `react/jsx-runtime`, `@deepseek-ai/cordis`, `@deepseek-ai/dsh-client-ui-primitives`) and registers the `settings.section` slot cleanly with bilingual `en`/`zh` copy.

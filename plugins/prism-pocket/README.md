# @prism/prism-pocket

English | [中文](README.zh.md)

Pocket remote access for Prism: the web surface, usable from a phone, chat bots that drive the workspace from six IM channels (with three more delegated to the upstream connectors), and the agent able to call you back.

A client-side patch plugin — zero changes to the web app itself. Every adaptation anchors on the app's own `[data-slot]` seams, degrades per feature when an anchor is missing, and never touches the desktop experience.

## Features

**Mobile adaptation** (active on narrow coarse-pointer viewports, or `?pocket=1` in the URL):

- Left-edge swipe opens the sidebar as an overlay drawer; the browser back gesture closes the drawer before it leaves the page; any navigation from inside the drawer dismisses it.
- The soft keyboard is tracked through `visualViewport`: the header yields while the composer dock stays, and safe-area insets are respected.
- Plain `Enter` inserts a newline on touch keyboards (IME and modifier chords unaffected).
- Composer control rows scroll instead of wrapping; message tables scroll horizontally; accidental double-tap zoom and rubber-band scrolling are disabled.

**Notifications**:

- In-page cards when the agent requests an approval or asks a user question; a system `Notification` while the page is hidden.
- Web Push (RFC 8291/8292, implemented on `node:crypto` — no push library) while the page is closed, for approvals, questions, completed turns, and run failures. Subscriptions and the VAPID keypair live under the DSH home's `pocket/` directory.
- Optional Bark relay (`barkUrl` config) as a push channel for iOS without an installed PWA.

**Bot channels** (six bot channels, configured on the Pocket settings page, plus three channel cards that delegate to the upstream connectors):

- Telegram, Discord, Slack, and QQ connect outbound — a WebSocket long connection or polling from this machine, no public IP, no tunnel.
- WeChat (公众号/测试号) and WhatsApp (Cloud API) receive through signed callback routes the plugin registers on the webserver; the page shows the URL to register and the reachability hint (Tailscale Funnel or your own reverse proxy).
- 飞书/Lark, DingTalk, and WeCom are implemented by the upstream CLI connectors (`dsh-feishu`/`dsh-dingtalk`/`dsh-wecom` around lark-cli/dws/wecom-cli): their cards name the implementation source and keep no credentials, the account is connected on the Plugins page, the model sends and receives through the connector's skill, and Pocket no longer delivers their inbound messages into a session.
- Channel traffic drives **roles**: credentials stay one channel-level connection, and a channel carries multiple roles, each with its own persona (injected into the bound session's system prompt), claim code, and session binding. Channel cards create and remove roles and edit personas. Right-click a sidebar session or press "Connect a session" on the Bot channels panel to open the wizard: pick a channel, pick or create a role, then persona and an optional patrol task. Inbound messages route by chat to a role, and a session can be bound by at most one role across channels.
- Bindings answer only to their operator: send `/start <code>` with the role's code from the chat (codes show on the channel's card; a channel never binds on its first message; a role the client pre-bound keeps the chosen session when the chat claims it), `/new` rebinds from any chat you operate, `/stop` stops the turn when the agent exposes the affordance, `/patrol` and `/patrol off` list or clear the session's patrol tasks, `/help` lists the commands. Mind that once a group claims a role, **any group member** @mentioning the bot drives that session — never claim a role over a sensitive workspace into a public group. Replies return to the bound chat, chunked to the channel's limit; a pending approval or user question reaches the chat as numbered choices — `1`/`y` approves, `2`/`n` rejects, a number picks a question's option, and 120s of silence delegates to the app's own surfaces.
- Media both ways: inbound images, files, and voice enter the session (voice stores as a file for now, transcription degrading on provider availability; a stranger's media is never downloaded); files the agent presents and images upload through each platform's media API back to the chat, and a channel without the type degrades to a text notice. In groups only an @mention (or a reply to the bot) triggers; Telegram groups need privacy mode off or the bot as a group admin.
- Long turns and patrols: a turn past `pocket.progressUpdates.startAfterMs` (90s default) reports "Still running: <latest tool>" every `intervalMs` (120s default) until it ends; patrol tasks ride the host scheduler and inject a prompt into the bound session daily, hourly, or on a cron, with results returning through the normal reply path.
- Credentials and roles live in the DSH home's `pocket/bots.json` (mode 0600, version 2; an old file migrates into a default role), never leave a route response, and each channel's card reports per-field whether a value is stored. `Test` probes the cheapest credential check without sending a message. A file written while 飞书/DingTalk/WeCom were bot channels loses those entries on the next load.

**Remote access: local network first, Tailscale or a stable tunnel as the fallback**:

- The Pocket settings section offers three transports and starts on the local network: it finds the machine's private IPv4 address (192.168 first), and a listener bound to that address gives the phone `http://<address>:<port>/` directly — the fence already admits the listener's own bind address, so no trust entry is needed. The desktop app starts with `--bind-lan`, which binds the machine's private IPv4 addresses itself, so the page offers the trusted link and its QR directly. A deployment that listens on loopback only reports `not-bound`; the page then shows a bind button that puts the detected address on the running listener live (`POST /api/pocket/lan/bind`, no restart) beside the copyable `prism web --host <address> --port <port>` step — an address the OS reports but the listener did not bind is withheld, because a link to a port nothing listens on only hands the phone a connection timeout.
- Tailscale: it probes the local CLI and answers whether a phone can open this now, requests the advertised address instead of inferring from configuration, so a fence refusal and a missing proxy read differently, and offers the authenticated link to copy — the login token is what the phone trades for a session cookie — with the missing steps (`tailscale serve`, the `trustedHosts` entry for the ts.net authority) when the answer is no.
- Cloudflare tunnel or any stable HTTPS hostname: enter the public address your named tunnel serves. The page reports the cloudflared probe, prints `cloudflared tunnel run <name>` and a first-run `cloudflared tunnel --url http://127.0.0.1:<port>` test, and prints the `trustedHosts` entry for that hostname; the address counts as ready only after it answers the probe without a fence refusal. The kernel trust policy is read, never modified.

**Phone access is granted by the owner, never implied — by a ticket QR or an approved request**:

- **QR login**: the QR encodes a single-use login URL for the address the page shows, so the phone scans and is signed in with no approval step. The page mints the ticket when it opens, when the sign-in method or transport changes, and on `Refresh code`; the code is withheld once its two minutes have passed.
- **Pairing code**: the QR encodes the clean access page (`/pocket-pair`), not a login link. The phone generates a ticket in its own browser, shows the host-issued 8-character code, and waits; the Pocket page lists the request with its code, source address, and remaining minutes in either method, and only `Allow` hands back a login URL.
- Both credentials carry a single-use token: the phone exchanges it once for the ordinary 30-day browser cookie, a second visit gets the login page, and the token expires after two minutes. Neither QR carries the process launch token.
- Pending tickets live in memory only — a restart drops them — so nothing about a request survives the process, and denial, cancellation, and expiry each produce no login. Copying the authenticated link stays available as the manual fallback; it is the reusable launch token, so treat it like a password.
- The three anonymous routes sit outside `/api` and apply the Host/Origin fence before reading a body, accept JSON only, and cap the body at 1 KiB and the pool at 16 requests.

**PWA install**: manifest, icon, and service worker served by the plugin; the browser half injects the tags at runtime, so a phone browser can add Prism to the home screen.

## Install

The desktop runtime ships the plugin automatically. For a source web profile:

```sh
cd plugins/prism-pocket && node ../../node_modules/tsdown/dist/run.mjs --config tsdown.config.ts
prism plugin --profile web add link:<absolute path to plugins/prism-pocket>
```

Install with `link:` so the profile reads this checkout; a bare path installs a copy instead, and a copy taken before the build has no `lib/` to import.

## Configuration (`cordis.yml`)

```yaml
pocket:
  pushEnabled: true          # deliver push notifications at all
  notifyTurnComplete: true   # notify on clean turn completion, not just blocking asks
  barkUrl: https://api.day.app/<device-key>   # optional Bark relay
```

## Notes and limits

- The webserver rejects wildcard binds and unknown Host/Origin authorities by design; the settings page explains the exact command for the path you choose. Tailscale `serve` and a named tunnel both provide HTTPS, which browsers require for push and service workers on non-localhost origins.
- Binding the local-network address exposes the whole app to that network; a QR-login code or an approved pairing is what admits a phone, the copied login link admits one without either, and a QR-login code admits whoever scans it first within its two minutes. A phone opened over plain `http` also gets no service worker, push, or home-screen install — those need the HTTPS of Tailscale or the tunnel.
- The plugin never starts, stops, or configures Tailscale or the tunnel process, and reads no tunnel credentials; a random quick-tunnel hostname cannot pass the fence, so the stable name of a named tunnel is what the page stores.
- iOS home-screen icons fall back to a screenshot (SVG touch icons are unsupported there); PNG icons are a follow-up.
- The service worker keeps its own small zh/en text table because it lives outside the client context.

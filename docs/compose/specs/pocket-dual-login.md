---
feature: pocket-dual-login
status: in-progress
updated: 2026-12-18
branch: feat/pocket-dual-login
worktree: .worktrees/pocket-dual-login
commits: cdcf16517d..HEAD # filled at delivery
---

# Pocket: QR login beside pairing-code login

English | [中文](pocket-dual-login.zh.md)

## Report

In progress: T1 removes the bundler cookie rewrite, T2–T4 add the QR-login ticket and the two-mode Pocket page.

## [S1] Problem

A phone never signs in over the plain-HTTP local-network transport on a packaged desktop build. Every bundle run rewrites the token plugin's browser-session cookie attributes in `apps/desktop/scripts/bundle-runtime.mjs` (`patchDesktopBrowserAuth`, added 2026-10-02) from `SameSite=Strict` to an unconditional `SameSite=None; Secure`, so that the shell's cross-site iframe could store the cookie. Since 2026-11-16 the window authenticates through the shell's loopback proxy, which attaches the session itself, so the rewrite has no remaining consumer. Browsers refuse a `Secure` cookie on `http://<lan-address>:<port>`: the token exchange answers `303` with the cookie, the phone drops it, and the phone lands on the login page. Reproduced on the installed 0.3.0-rc.2 runtime: pairing request, owner approval, and the issued URL all succeed, then `Set-Cookie: …; HttpOnly; SameSite=None; Secure` arrives over plain HTTP.

The Pocket page offers only pairing-code login. Its QR encodes `/pocket-pair`, so every scan ends in "waiting for approval on the computer" until the owner opens the Pocket page and allows the code within five minutes. The scan-to-sign-in the page had before [pocket-device-pairing](pocket-device-pairing.md) is gone.

## [S2] Design

### S2.1 Cookie attributes come from the workspace build

Delete `patchDesktopBrowserAuth` and its call. The shell's `launch_exchange` reads `name=value` before the first `;` of `Set-Cookie`, so the window does not depend on the attributes. The workspace source stays as it is: `SameSite=Strict`, with `Secure` only when the listener serves TLS.

### S2.2 The bundler fails loud on a rewritten cookie

`assertBrowserAuthStorable(entry)` in `bundle-runtime.mjs` runs after the closure patch passes and throws when the staged token library contains an unconditional `Secure` session-cookie template (the literal `SameSite=None; Secure\``). It is exported, and a smoke covers both the accepted workspace build and the rejected rewrite.

### S2.3 The QR-login ticket

`POST /api/pocket/qr` registers on the authenticated `/api` channel like the other owner routes and answers `{ url, expiresInMs }`. The URL is `connection.tokenLogin.mintOneTimeLoginUrl(target, 120_000)`: the same single-use URL an approved pairing hands out, spent by one `?token=` exchange. The address resolution moves out of `statusOf` into `accessOf(runtime)`, so the ticket targets the address the page shows without an earlier status read. Without a reachable address or a token provider the route answers `409 { error }`. Status reads mint nothing: the page polls every eight seconds and the one-time pool holds 64 tokens.

### S2.4 The two-mode Pocket page

A login-mode toggle sits above the QR and reuses the provider row's pressed-button markup.

- **QR login** (default): entering the mode (page open, mode switch, provider or tunnel change) posts once and renders the returned URL as the QR. The caption states the validity; a refresh button mints another ticket; once `Date.now()` passes the ticket's expiry the QR is replaced by an expired notice, re-evaluated on the existing eight-second status poll. A failed mint shows its error text beside the refresh button.
- **Pairing-code login**: the QR encodes `accessUrl` (`/pocket-pair`) as today, and the hint says the request is approved below.

The pending-requests card renders in both modes: a request can arrive while the page shows the other mode.

### S2.5 Why both modes can coexist

[pocket-device-pairing](pocket-device-pairing.md) removed the token from the QR because a seen QR granted access until the process restarted. The QR-login ticket is single-use and expires after 120 seconds, the same credential an approval issues, so a photo or a screen share of the code is dead after one redemption or two minutes. Pairing stays for when the QR must not sign anyone in by itself: the owner compares the code before allowing. The reusable copy-link stays as the manual fallback.

### S2.6 Tests and documentation

The bundler smoke drives the guard with the workspace build and with the rewritten literal. Host tests cover the ticket route (target, distinct URLs, `409`, no minting on status reads). Client pure-logic tests cover ticket narrowing and the QR target per mode and expiry. The Pocket README pair documents both modes; the `qr.ts` module comment, which still describes the pre-pairing design, is refreshed.

## [S3] Scope

- In scope: `apps/desktop/scripts/bundle-runtime.mjs` and its smoke; `plugins/prism-pocket` (ticket route, types, client, locales, tests, README pair).
- Out of scope: rebuilding or reinstalling the desktop app (reported to the owner as the deployment step); the token package's cookie logic; the upstream `remote-connection` package; PWA installation over plain HTTP; per-device revocation of issued cookies; a configurable ticket lifetime.

## Tasks

- [ ] T1: Remove the bundler cookie rewrite; add the fail-loud guard and its smoke (depends: none)
- [ ] T2: `POST /api/pocket/qr`, `accessOf` extraction, types, and host tests (depends: none)
- [ ] T3: Client login-mode toggle, ticket lifecycle, locales, and pure-logic tests (depends: T2)
- [ ] T4: Pocket README pair with its pairing record; `qr.ts` comment (depends: T3)

## [S4] Acceptance

- [ ] A staged desktop runtime keeps the workspace token library unchanged, and the bundler throws when that library contains `SameSite=None; Secure`.
- [ ] `POST /api/pocket/qr` answers `{ url, expiresInMs: 120000 }` with a URL for the address the status shows; two calls answer two URLs; without a reachable address it answers `409`; `GET /api/pocket/remote` mints no one-time token.
- [ ] QR login mode shows the ticket QR, its validity caption, and a refresh button; after the expiry the QR is withheld; pairing-code mode shows the pairing-page QR; changing the provider mints a ticket for the new address.
- [ ] The Pocket suite, the plugin typecheck, both tsdown faces, and the translation-pairing and markdown gates pass.

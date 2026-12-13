---
feature: pocket-anonymous-routes
status: delivered
updated: 2026-12-14
branch: fix/pocket-anonymous-routes (worktree .worktrees/pocket-anonymous-routes)
commits: 78f025c99f..6f5c18c103
---

# Pocket Anonymous Routes Declare Anonymous Auth

English | [中文](pocket-anonymous-routes.zh.md)

## Report

**What was built** — Every route the Pocket plugin registers outside the authenticated `/api` channel now declares `auth: 'anonymous'`: the pairing page and its request, status, and cancel operations; the PWA manifest, service worker, and icon; and the WeChat and WhatsApp bot callbacks. The WebServer resolves a missing route policy to `required` (a session cookie), so a cookie-less phone was refused before any handler ran: the QR opened a plain `401 unauthorized` page, no access code was issued, and the Pocket settings page had no request to approve — and the same default refused the PWA assets and the platform callbacks. The plugin's three structural registration types (`PairingRouteRegister`, `WebServerLike.register`, the `registerBotCallbackRoutes` parameter) now require `auth: 'anonymous'`, so an undeclared registration is a compile error inside this plugin. Admission still vets every request through Connection's Host/Origin fence before the anonymous allow, and the pairing handlers keep their own fence, body, and ticket checks.

**Verification** — `plugins/prism-pocket` vitest: 33 files, 290 tests, all green (baseline before the new spec: 32 files, 287 tests, green). The admission regression spec (`tests/pairing/admission.spec.ts`) failed red before the fix — `expected 401 to be 200` on `/pocket-pair` and `/pocket.webmanifest` — and passes after. `tsc -b packages/client/connection/tsconfig.host.json` exit 0; pocket `tsc -p tsconfig.json --noEmit` went from 33 baseline errors to 21 with zero new errors (12 resolved; the rest pre-existing fresh-worktree resolution errors). A real-stack probe (the built plugin mounted over the real WebServer and Connection) answered 401 on all five probed routes before the fix and, after it, answered: pairing page 200, ticket 200 with an 8-character code, status 200 `pending`, manifest 200, WeChat callback 404 `not configured` (the handler's own answer). `verify-translation-pairing` reports the new document pair consistent; `verify-md-wrap` clean. Review verdict: DELIVER, no critical findings.

**Journey log**

- The pocket suite's webserver fake calls handlers directly and never applies an auth policy, so the pairing feature passed its tests while every real cookie-less request was refused; a regression spec must mount the real WebServer when the bug lives in route admission.
- The upstream resync introduced the `auth ?? 'required'` route default, and out-of-tree plugins that register routes through structural types get no compile-time signal; the structural types now require the policy.
- A fresh worktree has no vendor build outputs, so the plugin tsconfig's built-declaration paths fall back to node_modules; importing the real webserver and connection types needed `tsc -b` of the connection host chain first.
- The out-of-tree plugin's gitignored lockfile had two stale copies, each wrong against `package.json` in a different way (one missing a removed devDependency, one lacking new ones); aligning the importer block by hand restored frozen install without touching resolutions.
- In the agent sandbox, lefthook's job shells (msys bash spawned by lefthook.exe) die with `0xC0000022` on `\BaseNamedObjects` creation while direct spawns of the same binary work, so the commits are left to the owner's terminal.

## [S1] Problem

A phone that scans the Pocket QR sees `401 unauthorized`: the pairing page at `/pocket-pair` does not load, so no access code appears and the Pocket settings page has no request to approve. The plugin registers every route outside the authenticated `/api` channel without an `auth` policy, and `WebServer` resolves a missing `auth` to `required`, which demands a session cookie that a phone, a platform callback, and a manifest fetch do not carry. The same default refuses the PWA manifest, service worker, and icon and the WeChat and WhatsApp bot callbacks. The pairing tests mount a fake webserver that calls handlers directly, so no test exercises route admission; this is why [pocket-device-pairing](pocket-device-pairing.md) passes its suite while a cookie-less phone is refused. A phone that already holds a cookie for the same `IP:port` passes `required`, which is why some devices pair and others fail after an address or port change or a cookie expiry.

## [S2] Design

### S2.1 Route policy

Each of the nine routes the plugin registers on the webserver declares `auth: 'anonymous'`: the pairing page and its `request`, `status`, and `cancel` operations; the manifest, service worker, and icon; and the WeChat and WhatsApp callbacks. `anonymous` keeps Connection's `webserver/authorize` listener in the request path, so the Host/Origin fence still runs before every handler, and the pairing handlers keep their own `isTrusted` check. The `/api` fetch routes are unchanged.

### S2.2 Structural registration types

The plugin reads the webserver through structural types because it ships without workspace type dependencies, so TypeScript cannot report a route object that lacks `auth`. `PairingRouteRegister`, the route parameter of `registerBotCallbackRoutes`, and `WebServerLike.register` each require `auth: 'anonymous'`, which makes a registration without it a compile error inside this plugin.

### S2.3 Regression test

`tests/pairing/admission.spec.ts` mounts the real `WebServer` and the real Connection plugin from source beside the plugin's `apply`, then sends cookie-less HTTP requests to the listening port. It asserts that the page, a ticket, the three PWA assets, and the two callback routes answer from their handlers, and that a route registered without `auth` on the same server still answers 401. The spec fails for the reported reason without the fix and keeps failing if the default policy changes.

### S2.4 Documentation

The JSDoc of the three registration points states the policy and its reason. The plugin README already describes the routes as anonymous and is unchanged. The upstream `remote-connection` sign-in page ("Pair this device") at the application root is a separate pairing system and is out of scope.

## [S3] Scope

- In scope: `plugins/prism-pocket` (three registration sites, their structural types and JSDoc, one regression spec, this document).
- Out of scope: WebServer's default policy; Connection's fence; the upstream `remote-connection` pairing page and its settings section, which the desktop shell does not register; pairing-page copy and retry behavior; firewall and network reachability.

## Tasks

- [x] T1: regression spec over the real WebServer and Connection, red before the fix (depends: none)
- [x] T2: pairing routes declare `auth: 'anonymous'`; structural type and JSDoc (depends: T1)
- [x] T3: PWA assets and bot callbacks declare `auth: 'anonymous'`; structural types and JSDoc (depends: T1)
- [x] T4: pocket suite green, typecheck shows no new error, document pair recorded (depends: T2, T3)

## [S4] Acceptance

- [x] Without a cookie, `GET /pocket-pair` answers 200 with the pairing page.
- [x] Without a cookie, `POST /pocket-pair/request` answers 200 with an access code.
- [x] Without a cookie, the manifest, service worker, and icon answer 200, and the WeChat and WhatsApp callback routes reach their handlers.
- [x] A route registered without `auth` on the same server still answers 401.
- [x] The pocket suite passes and the plugin typecheck reports no new error.

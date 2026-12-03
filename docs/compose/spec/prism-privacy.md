---
feature: prism-privacy
status: delivered
updated: 2026-12-02
branch: feat/prism-privacy
commits: 9c633368be..HEAD
---

# Prism Privacy Plugin and Preview-Label Removal

English | [中文](prism-privacy.zh.md)

## Report

**What was built** — One out-of-tree bundle, `plugins/prism-privacy`, plus the two client copy cleanups. The bundle patch disables the seven telemetry rows this release ships (`deepseek-llm-api-extensions`, `session-log-deepseek`, `plugin-package-inventory-deepseek`, `session-telemetry-otel`, `product-analytics`, `desktop-product-telemetry`, `otel`). The transport guard wraps `globalThis.fetch` and the `node:http`/`node:https` module exports once per process, with every live instance's rules applying: telemetry hosts, the environment's OTLP endpoints, and the account-notification interaction beacons are refused; every `x-deepseek-harness-*` header, the `dsh_otel_report` channel header, and the `dsh-profile/<name>` UA tag are stripped; top-level `dsh_*` JSON fields are removed; the DeepSeek Search endpoint loses `ori_question` and its `query` is redacted. On a live model call the request body's content strings are redacted behind `__PV_<KIND>_<HEX>__` placeholders derived from a machine-local salt (persisted at `<home>/.prism-privacy-salt`, mode 0600), covering API keys, PEM private keys, JWTs, `Bearer`/`Basic` credentials, URL-embedded passwords, contextual credential assignments, JSON credential members, emails, Chinese mobile numbers, checksum-validated national IDs, private LAN IPs, and the OS username in home paths. The `llm/stream` boundary restores every placeholder in streamed text, reasoning, and tool-call arguments — complete tokens during streaming, whole-JSON restoration at block end — and a ~45-token prompt section tells the model to keep placeholders verbatim. `/privacy` reports counters, never values. The homepage hero badge and the preview-notice copy left with the welcome text renaming.

**Verification** — `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts` from `plugins/prism-privacy`: 36/36 across `demo.e2e.spec.ts` (the live transcript: full conversation of every value class, wire shows placeholders only, streamed reply restores all values across 7-character chunks, tool JSON restores the multiline PEM, persisted-salt stability across runtimes), `detect.spec.ts` (matcher precision, vault stability, streaming restoration across split chunks and quoted PEM values in JSON arguments), `guard.spec.ts` (real-HTTP wire: identity headers, `dsh_*` fields, `ori_question`, blocked hosts, environment OTLP prefixes on both transports, notification beacons), and `apply.spec.ts` (real Cordis `LlmRuntime` + real HTTP end-to-end: placeholders on the wire, real values restored in the streamed reply, cross-restart salt stability, disabled passthrough, telemetry-record redaction, header stripping). `tsc -p tsconfig.json --noEmit` clean; tsdown build complete; `verify-md-wrap` and `verify-translation-pairing` pass on all new and changed pairs (the `prism-team` README divergence is pre-existing on master).

## [S1] Problem

DeepSeek Harness ships default-on telemetry and metadata upload paths across official DeepSeek LLM requests (`dsh_session_log`, `dsh_plugin_packages`, `x-deepseek-harness-*` headers including new `0.2.3-alpha.3` subagent headers), OpenTelemetry exporters (`session-telemetry-otel`, `desktop-product-telemetry`), DeepSeek web search (`ori_question`), account notification event beacons, and `User-Agent` profile attribution. Existing community bundle `scarletkc/dsh-no-telemetry` disables seven fixed row ids and strips `fetch` headers/fields, but leaves gaps when upstream renames rows, exports over `node:http`/`node:https`, adds new paths, or sends raw secrets and personal identifiers inside conversation prompts and tool results.

Additionally, the `0.2.3-alpha.2` upstream resync reintroduced the unstyled `hero.preview` (`预览版` / `Preview`) text beside the homepage headline in `EmptyHero.tsx`, while the first-run onboarding modal still carries `预览版说明` / `Preview Notice` copy referencing DeepSeek Harness 0.2 preview.

## [S2] Design

### [S2.1] Multi-layer telemetry and metadata guard

`plugins/prism-privacy` is an out-of-tree DSH/Prism bundle under `plugins/prism-privacy/` (automatically built and shipped by `apps/desktop/scripts/bundle-runtime.mjs` and independently installable via `dsh plugin` / `prism plugin`). It combines three defense layers so renamed rows or newer upstream releases cannot silently leak telemetry:

1. **Bundle patch (`cordis.patch.yml`)**: Disables `deepseek-llm-api-extensions`, `session-log-deepseek`, `plugin-package-inventory-deepseek`, `session-telemetry-otel`, `product-analytics`, `desktop-product-telemetry`, and `otel`, then inserts the `prism-privacy` Host plugin.
2. **Cordis service and waterfall guards**: Registers an unconditional exclusion on `sessionLogDeepSeek` when mounted, mounts a `session-telemetry/record` listener that placeholder-substitutes every record's body and identity attributes before any backend sees it (so a deployment that re-enables telemetry exports no plaintext), and strips `x-deepseek-harness-*` / the `User-Agent` profile tag on `llm-pi-ai/request-headers`.
3. **Host transport guard (`globalThis.fetch` + `node:http`/`node:https`)**: Rejects requests to `blockedHosts` (default `deepseeksvc.com`) and exact URL prefixes configured in `DSH_TELEMETRY_OTLP_URL` / `DSH_PRODUCT_ANALYTICS_OTLP_URL` across both `fetch` and `node:http`/`node:https` (covering OTLP exporters that bypass `fetch`). Optionally blocks `POST .../api/v0/users/notifications/events` tracking beacons without breaking account login. Strips every `x-deepseek-harness-*` header (covering `-user-id`, `-session-id`, `-compact`, `0.2.3-alpha.3` `-session-type`, `-subagent-parent-session-id`, and future additions), strips `x-channel: dsh_otel_report`, neutralizes `dsh-profile/...` in `User-Agent`, removes every top-level `dsh_*` JSON body key, and removes `ori_question` (while redacting secrets/PII in `query`) on `/v1/tools/search`.

### [S2.2] Reversible secret and PII vault without intelligence loss

To prevent raw secrets and personal data from leaving the machine while keeping model reasoning accurate and returning real values into answers and tool writes:

1. **Deterministic local-only placeholders**: A local 32-byte random salt (persisted with mode `0o600` at `<home>/.prism-privacy-salt` when `persistSalt` is true, never uploaded) derives placeholders via `HMAC-SHA256(salt, kind + ':' + value)` in the syntax-safe ASCII form `__PV_<KIND>_<8HEX>__` (valid in JSON, URLs, `.env`, YAML, shell, and source code). Plaintext secrets are never written to a separate vault file; in-memory reverse maps are populated on outbound scan with a bounded LRU ceiling (`maxEntries`, default `10000`).
2. **High-precision layered detection**:
   - **Secrets (enabled by default)**: PEM private key blocks, provider-prefixed API keys (`sk-`, `sk-ant-`, `sk-proj-`, `ghp_`/`gho_`/`ghu_`/`ghs_`/`github_pat_`, `AKIA`/`ASIA`, `AIza`, `xox[baprs]-`, `glpat-`, `hf_`, `npm_`, `pypi-`, `SG.`, `sq0[a-z]{3}-`), valid 3-part JWTs, `Authorization: Bearer`/`Basic` credentials, URL embedded credentials (`scheme://user:PASS@host`), and contextual secret assignments (`*_KEY`, `*_SECRET`, `*_TOKEN`, `*_PASSWORD`, `passwd`, `pwd`, JSON `"apiKey"`/`"secret"`/`"token"`/`"password"`). Never matches bare git SHAs, SHA-256 digests, or UUIDs.
   - **PII and local machine info (enabled by default, independently toggleable)**: Emails (excluding `example.*`, `localhost`, `*.noreply.github.com`), Chinese mobile numbers (with digit boundaries avoiding timestamps/IDs), valid 18-digit Chinese national IDs (verified with ISO 7064 Mod 11-2 checksum), RFC1918 private LAN IPs (`10.x`, `172.16-31.x`, `192.168.x`; never loopback `127.x` or `0.0.0.0`), and the current OS username anchored in home-directory paths (`C:\Users\<user>`, `/Users/<user>`, `/home/<user>`), skipping short/generic names (`root`, `admin`, `user`, etc.).
   - **Custom rules**: `customLiterals` (secret-role volatile config list) and `customPatterns` (validated regex list).
   - **Multi-turn continuity**: Previously vaulted secrets (length >= 6) are matched literally on subsequent turns even when echoed without their original key-name context, preserving exact placeholder identity and prompt-cache hits.
3. **Outbound redaction + inbound streaming restoration**:
   - A `llm/stream` waterfall listener runs each `iterator.next()` inside an `AsyncLocalStorage` scope marking an active LLM call, calling `next()` once (never double-firing sibling `llm/stream` listeners such as `session-title` or `timeline`).
   - Inside `globalThis.fetch`, when that LLM call scope is active, the JSON request body is parsed and only content-bearing string fields are recursively redacted (preserving structural fields such as `model`, `id`, `tool_use_id`, `tool_call_id`, `type`, `role`, `name`, `signature`, `encrypted_content`, `media_type`, base64 image `data`, and HTTP auth headers).
   - On the inbound `StreamChunk` stream, per-block streaming prefix buffers restore `__PV_<KIND>_<8HEX>__` across split SSE chunks: raw values for `text-delta`, `reasoning-delta`, `TextBlock`, and `ReasoningBlock`; JSON-string-escaped values for and JSON-parsed recursive string restoration for `block-end` `ToolCallBlock.arguments` (with escaped-text fallback on malformed JSON). Argument deltas keep their placeholders — a value with quotes would corrupt the streaming JSON if restored mid-argument — so the assembled arguments restore wholesale at block end; multiline PEM keys or quotes therefore never break tool JSON.
   - A concise system-prompt section (45 tokens, toggleable via `injectPromptGuidance`) instructs the model to treat `__PV_*__` tokens as real local handles that are automatically restored in replies and tool arguments, preventing the model from refusing or asking the user to re-paste keys.
   - A `/privacy` command reports active protection status and redaction/block counters using placeholder tags only, never printing raw secrets.

### [S2.3] Preview-label and onboarding-copy cleanup

- Remove the `hero.preview` span and `titleGroup` wrapper from `packages/client/ui-conversation/src/client/skeleton/EmptyHero.tsx` and remove `hero.preview` from all locales in `packages/client/ui-conversation/src/client/locales.ts`, adding `PRISM-DIVERGENCE` markers under area A2 and updating `skeleton.client.spec.tsx`.
- Update `welcomeTitle` and `welcomeBody` across all locales in `packages/client/ui-settings-models/src/client/locales.ts` from "Preview Notice / 预览版说明" (DeepSeek Harness 0.2 preview copy) to Prism Agent welcome copy while keeping `WELCOME_NOTICE_VERSION` unchanged so already-acknowledged users are not re-prompted. Update `welcome-notice.client.spec.tsx`, `apps/web/tests/scaffold.ts`, `apps/web/tests/onboarding-deepseek-config.e2e.ts`, and `apps/web/tests/expected/onboarding-deepseek-config/welcome.expected.md`.

## [S3] Scope

- In scope: `plugins/prism-privacy/` (Host plugin, bundle patch, locales, icon, README pair, build config, unit + wire + Cordis integration tests); homepage hero preview removal in `ui-conversation`; onboarding notice copy update in `ui-settings-models` and its web e2e expectations; fork divergence index update (`docs/compose/spec/fork-upstream-divergence.{md,zh.md}`).
- Out of scope: Resyncing the repository to upstream `dsh-v0.2.3-alpha.3` (1150-commit React 19 upgrade); modifying Tauri desktop auto-updater endpoints; custom browser settings panel beyond the volatile `Config` form auto-generated by `dsh-settings`.

## Tasks

- [x] T1: Remove homepage hero `预览版` badge and update first-run onboarding modal copy and tests (covers: S2.3) (depends: none)
- [x] T2: Implement `plugins/prism-privacy` deterministic vault, secret + PII detector, JSON content walker, streaming restorer, and volatile config schema (covers: S2.2) (depends: none)
- [x] T3: Implement `plugins/prism-privacy` telemetry/network guard (`fetch` + `http`/`https` + Cordis hooks), plugin entry (`/privacy` + prompt guidance + `llm/stream`), bundle patch, icon, locales, and README pair (covers: S2.1, S2.2) (depends: T2)
- [x] T4: Write unit, real-HTTP wire recorder, and real-Cordis `LlmRuntime` + `SessionTelemetryCoordinator` integration tests for `plugins/prism-privacy` (covers: S2.1, S2.2) (depends: T3)
- [x] T5: Update divergence index and doc pairings, run focused verification gates, complete independent review, and finalize spec (depends: T1, T4)

## [S4] Acceptance

- [x] Homepage `HeroShell` renders no `预览版` / `Preview` badge and `ui-conversation` tests pass.
- [x] First-run onboarding modal renders Prism Agent welcome copy with no `预览版说明` / `Preview Notice` text, and `ui-settings-models` unit tests pass.
- [x] `plugins/prism-privacy` builds cleanly with `tsdown` and passes `tsc --noEmit` and all Vitest unit/wire/integration tests.
- [x] Real-HTTP wire test proves: `dsh_*` body fields, `x-deepseek-harness-*` headers (including `0.2.3-alpha.3` `session-type` and `subagent-parent-session-id`), `ori_question`, and `dsh-profile/` UA tags are stripped; OTLP hosts (`*.deepseeksvc.com` and env OTLP URLs) are blocked over both `fetch` and `node:http`; `session-telemetry/record` placeholder-substitutes record bodies and identity attributes.
- [x] End-to-end `LlmRuntime` + HTTP wire test proves: secrets (API keys, PEM private keys, JWT, DB URL passwords, `.env` values) and PII (emails, phones, national IDs, private LAN IPs, home-path username) never appear in outbound HTTP bodies, deterministic placeholders remain stable across turns and restarts with the same salt, and both streamed assistant replies and tool-call JSON arguments (including multiline PEM keys and quotes) restore the exact real values across split SSE chunks.
- [x] Doc gates (`verify-md-wrap`, `verify-translation-pairing`) pass on all created/modified docs.

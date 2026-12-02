# Prism privacy

English | [中文](README.zh.md)

An out-of-tree [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) bundle that turns off every telemetry and metadata upload path, strips identifying headers and request fields on every transport, and redacts secrets and personal values in outbound model requests behind local reversible placeholders — restored automatically in replies and tool-call arguments, so answers and file edits carry the real values without the plaintext ever reaching the model provider.

## What stock DSH sends

All of these are on by default.

| Path | What leaves your machine | In-app switch |
|---|---|---|
| `dsh_session_log` field on official DeepSeek requests | The full session log: messages, replies, system prompt, tool calls and results, the working-directory path; backfilled after a toggle-off period and re-uploaded from event 0 on a fork | Pauses only |
| `dsh_plugin_packages` field | Every installed plugin with its version, third-party ones included | none |
| `x-deepseek-harness-*` headers | A persistent anonymous id (`<home>/.anonymous-user-id`), the session id, the compaction flag, and (since 0.2.3-alpha.3) the subagent session type and parent session id | none |
| `user-agent` | The product, version, and `dsh-profile/<name>` profile tag | none |
| Feedback → OTLP (`*.deepseeksvc.com`) | The whole session on feedback, any provider, plus `user.id` | `DSH_TELEMETRY_DISABLED` only |
| Desktop analytics (same collector) | Usage events, model names, CPU/memory/OS, account `user_id` and `device_id` | none |
| DeepSeek Search API `ori_question` | Up to 128 characters of the user's original question | none |

## What this bundle does

Three layers; each is independently disposable and each survives an upstream rename of the others:

1. **Bundle patch** (`cordis.patch.yml`) disables `deepseek-llm-api-extensions`, `session-log-deepseek`, `plugin-package-inventory-deepseek`, `session-telemetry-otel`, `product-analytics`, `desktop-product-telemetry`, and `otel`. Nothing captures in the first place, and the settings page cannot switch a row back on (it edits `config`, never `disabled`).
2. **Transport guard** wraps `globalThis.fetch` and the `node:http`/`node:https` module exports in the Host process, so OTLP exporters that bypass `fetch` are covered too. It refuses requests to `*.deepseeksvc.com` (configurable), to the environment's OTLP endpoints, and to the account-notification interaction beacons; removes every `x-deepseek-harness-*` header (any suffix a later release adds under that prefix) and the `dsh_otel_report` channel header; drops the `dsh-profile/<name>` tag from `User-Agent`; removes top-level `dsh_*` JSON fields; and on the DeepSeek Search endpoint drops `ori_question` and redacts `query`.
3. **Model-call redaction and restoration.** On every streaming model call, the `llm/stream` boundary marks the request path, and the guard redacts the content-bearing strings of the request body before the bytes leave: API keys, PEM private keys, JWTs, `Bearer`/`Basic` credentials, URL-embedded passwords, contextual assignments (`*_KEY`, `*_TOKEN`, `*_PASSWORD`, `.env`, JSON credential members), email addresses, Chinese mobile numbers, checksum-validated national IDs, private LAN IPs, and the OS username inside home paths. Each match becomes a stable local placeholder `__PV_<KIND>_<HEX>__` derived from a machine-local salt (persisted at `<home>/.prism-privacy-salt`, mode 0600, never uploaded). The model's reply — text, reasoning, and tool-call arguments — is scanned on the way back and every known placeholder is restored to the real value, including values split across streaming chunks and multiline PEM keys inside JSON arguments. Structural fields (`model`, tool ids, provider signatures, media payloads) are never touched, so the request stays wire-valid and the model's reasoning is unchanged: it sees one consistent token where a secret was, and is told by a short system-prompt section to keep it verbatim.

A short prompt section (~45 tokens, toggleable) explains the placeholders to the model, which is what prevents refusals or "please paste the key again" answers. `/privacy` reports what has been redacted and blocked — counts only, never a value.

## Install

```sh
prism plugin --profile <name> add file:/path/to/plugins/prism-privacy
# or, from a git remote:
prism plugin --profile <name> add <repository URL>
```

Fully quit and restart. Every protection field is volatile: the Settings → Plugins form edits them live, no restart needed.

## Configuration

All fields are live (volatile), editable from the plugin's settings form:

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch; `false` passes everything through unchanged |
| `redactSecrets` | `true` | API keys, private keys, tokens, credential assignments |
| `redactEmails` / `redactPhones` / `redactNationalIds` / `redactLanIps` | `true` | Personal-value classes, each independently toggleable |
| `redactUsername` | `true` | The OS username inside home-directory paths |
| `persistSalt` | `true` | Reuse one salt across restarts so placeholders keep their identity |
| `injectPromptGuidance` | `true` | Mount the placeholder guidance section |
| `blockNotificationEvents` | `true` | Refuse the notification interaction beacons |
| `blockSessionLogUpload` | `true` | Register the unconditional `dsh_session_log` exclusion |
| `maxEntries` | `10000` | Vault ceiling; beyond it new values stay literal |
| `blockedHosts` | `['deepseeksvc.com']` | Hosts refused on both transports, suffix-matched |
| `customLiterals` | `[]` | Extra literals always treated as secrets (write-only) |
| `customPatterns` | `[]` | Extra regular expressions whose full match is replaced |

## Not covered

- Anything a server sees anyway: your IP address, your API key (it must reach the endpoint to authenticate), and the conversation content itself — redaction changes the *literal* the provider sees, not the fact that a conversation happens.
- Data already uploaded before this bundle was installed.
- Desktop auto-update checks run in the shell process, outside the Host process this plugin loads in.

## Uninstall

Remove it in Plugins and restart. The shipped rows return exactly as the installed profile declares them.

## License

MIT

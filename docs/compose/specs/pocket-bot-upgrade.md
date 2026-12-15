---
feature: pocket-bot-upgrade
status: delivered
updated: 2026-12-03
branch: feat/pocket-bot-upgrade
commits: 0a16e81464..330a8be5f5
---

# Pocket Bot upgrade: rich media, multi-bot personas, proactive service, and session-side binding

English | [中文](pocket-bot-upgrade.zh.md)

## Report

**What was built** — The Pocket IM bot upgrades from "one plain-text binding per channel" to the QBot/OpenClaw shape: multiple **role entries** above channel-level credentials (each persona injects into its bound session through the `system-prompt/assemble` waterfall, with an independent claim code and session binding), with automatic migration of the v1 `bots.json`; six channels (Telegram/Discord/Slack/QQ/WeChat official account/WhatsApp) gain two-way **rich media** (images/files/voice download lazily — bytes are fetched only after authority passes, outbound media uploads through each platform's media API with text degradation when unsupported or oversized) and **group @ gating** (direct chats accept everything, group chats only @/replies, with leading @ stripped); **long-task progress reports** (beyond 90s, report the latest tool every 120s) and host-schedule-based **scheduled patrols** (title-prefix scoping, managed via `/patrol` and `/patrol off`); a **right-click binding wizard** (session-row right-click presets the session, the settings page's "bind session" flow with a picker step, four steps across channel → entry → persona + patrol), binding in both directions.

**Verification** — Plugin tests 29 files/273 cases all green; `tsc -p plugins/prism-pocket/tsconfig.json --noEmit` 0 errors; `build:artifacts` 401 artifacts ✓; `verify-upgrade-guides`, `verify-translation-pairing` (README re-recorded) ✓; independent review PASS-with-notes, with the critical finding (Telegram dedup key missing chatId) and M3/M5/M7/M8 fixed and re-verified (330a8be5f5). PRE-EXISTING: build:check host/client aggregates 6 errors each (prism-wiki tests, reproduced on the main checkout), doc-sync six gates (reproduced on the main checkout).

**Pending real-account testing** (no real-account environment): real image/file/voice exchange per channel, live group @ triggering, the Telegram privacy-mode toggle, and end-to-end wizard operation in a real browser.

**Journey log** —
- The binding-conflict warning (BINDING_TAKEN) was unreachable once the store rejected early, so `bindRole` throws fail-loud and the branch was deleted — when defensive code is unreachable at the caller, delete it rather than keep a branch waiting for coverage.
- `ImageAttachmentRef` is a structural object, not a branded string; three call sites (outbox extraction/index structural signature/test fakes) were all first written as branded strings — read the type definitions before adopting a new service; do not guess from the name.
- `@deepseek-ai/dsh-schedule` has no npm package; offline and online installs both fail — the seam became a structural facade with a locally mirrored timing discriminant, while the server still validates fully.
- Recorded deviations: the wizard binds through the existing `/api/pocket/bots` actions instead of a new `/bindings` route (S2.7 amended); progress summaries take only `tool/call` (narrower than S2.5's `step/*`); four channels strip only the **leading** @ segment; entries have no individual enable/disable; WeChat/WhatsApp outbound voice (QQ/WeChat files) throws and degrades per platform limits; outbound speech synthesis (TTS) and speech-to-text provider adoption remain finish-up work.
- The chat-header second entry was not built: `conversation.session.header` is a single slot (injection replaces the whole area) and needs an upstream list slot; the settings-page entry covers the reverse direction and a small later change can add it.

## [S1] Problem

Pocket's IM bot (`plugins/prism-pocket`) currently exchanges plain text only, binds one session per channel, has no personas, and no scheduling; binding can only start from a pairing code in the settings page. Against market bots (Qoder QBot, OpenClaw, AstrBot/Coze) it misses four blocks: rich-media exchange, group @ triggering, persona-based multi-bot, long-task progress reports and scheduled patrols; and users cannot put a session into bot mode from the session side with one click.

## [S2] Design

### S2.1 Bot entry model (multi-role + persona)

- Credentials stay **channel-level** (one connection per channel, as today); a channel gains multiple **entries**, each `{ id, name?, persona?, binding? }`, binding = `{ sessionId, chatId, senderId }`.
- `bots.json` advances to v2: loading v1 migrates one-way into that channel's default entry (`id: <channel>-default`, inheriting sessionId/chatId/senderId); writes produce v2 only, no dual format; the 0600 file mode is unchanged.
- Inbound routing: matches `chatId → entry` bindings; unbound chats fall to the channel's **default entry** (the first entry, selectable). Commands (`/start /new /stop /help`) resolve in the entry context and `operatorAuthorized` semantics are unchanged (entry-level senderId).
- Persona injection: pocket registers one `ctx.systemPrompt.section` (order adjacent to the preset/persona PERSONA section) whose `text` is a function: it looks up the entry persona bound to `context.session?.id`, returning an empty string without a binding. The persona text persists with the `system/message` event, satisfying "model-visible ⟺ logged"; changing a persona needs no new session event type.
- Settings page: the channel card renders the entry list (name, persona input, bound-session display, claim code, default mark; enable/disable stays channel-level); the credential form stays channel-level.

### S2.2 Inbound media

- `BotInbound` gains optional `media?: InboundMedia[]`, `InboundMedia = { kind: 'image' | 'file' | 'voice', url?, mediaId?, mime?, filename? }`; the adapter performs downloads.
- Six-channel parsing extends: Telegram (`getFile` → download), Discord (`attachments`), Slack (`files.info` download URL), QQ (officially supported rich-media messages), WeChat official account (temporary material API, images/voice), WhatsApp (media id → Graph media download). Unsupported types keep dropping with a warn count.
- Delivery chain: download bytes → `ctx.attachments.saveImages/saveFile` → `createUserMessage` content = text block + `ImageBlock`/`FileBlock` → `agent.followup` (source stays `pocket-bot`). Files rely on the existing "handle text + `fileHostPath`" projection, read by the model with fs tools.
- Voice: transcribe through the `ctx.speechToText` provider chain first; the transcript joins the message text as `[Voice] <text>`; without an available provider or with an unsupported format, degrade to a `FileBlock` stored as-is. Limits follow the SpeechController Config (`maxAudioBytes`/`maxDurationSeconds`); channel audio formats (OGG/M4A etc.) versus provider compatibility is pinned at implementation time, incompatible always degrades.
- Size gate: check Content-Length/platform byte counts before download; drop oversized items and reply with one notice to the chat.

### S2.3 Outbound media and deliverable return

- `BotHandle` gains optional `sendMedia?(chatId, media)`; `OutboundMedia = { kind: 'image' | 'file', bytes, filename, mime, caption? }`. Adapters without `sendMedia` degrade in the outbox to text (filename + description).
- `bots/shared/http.ts` adds a multipart/form-data helper (required by Telegram/Discord).
- Channel implementations and per-type size limits: Telegram `sendPhoto`/`sendDocument`; Discord multipart attachment; Slack `filesUploadV2`; QQ official rich media (images/voice; files degrade per platform support); WeChat official account material upload + customer-service message (images/voice; files unsupported → text degradation, bounded by the 48h material window); WhatsApp `/media` upload + image/document messages. Oversized or unsupported → text degradation.
- Outbox signal surface extends: ① `ImageBlock` in `assistant/message` → sendPhoto; ② the `deliverables/presented` event's `files[]` → kind decided by extension/mime, relative paths resolved against the session cwd, read the file → sendMedia, `description` as caption. Serial delivery and per-chat queueing follow the existing `BotOutbox`.

### S2.4 Group chats and @mention

- Unified trigger rule: direct/C2C chats → every message; group chats → only @bot or replies to the bot.
- Telegram: parse `entities` `mention`/`text_mention` and `reply_to_message.from.id`; the README documents closing privacy mode or promoting the bot to group admin, otherwise group messages never arrive.
- WhatsApp: group message whose `mentioned jids` include the bot number.
- QQ: keep `GROUP_AT_MESSAGE_CREATE` (the platform dispatches only @).
- Discord/Slack: keep channel-level behavior, adding mention detection for S2.1's entry routing.
- Strip the @ segment before handing text to the agent. WeChat official accounts have no group chats; not applicable.

### S2.5 Long-task progress reports

- New Config node `progressUpdates: { enabled (default true), startAfterMs (default 90000), intervalMs (default 120000) }`.
- After delivering a followup, attach a listener: while the turn has not ended, every `intervalMs` take one line from the latest `tool/call` events ("Still running: <latest tool>") and send it through the outbox to the bound chat; cancel when the turn ends. Complements the existing Web Push/Bark completion pushes; neither replaces the other.

### S2.6 Scheduled patrols

- Reuse `ctx.schedule.create`: timing supports daily/weekly/cron/every; target is `'session'` (the bound session) or `'new_once'`; the wizard generates the prompt. Patrol assistant messages return to the chat through the existing outbox — no new channel code.
- Entries: ① optional "scheduled patrol" in the binding wizard (frequency + prompt); ② the bot entry card lists the schedules on that entry's session and can delete them; ③ a new bot command `/patrol` to view and `/patrol off` to clear (acting on the bound session).

### S2.7 Session-side right-click binding (both directions)

- Session list row: register "Connect Pocket Bot" through the existing `sidebar.workspaces.session.menu.item` list slot (following prism-transfer's slot contribution approach).
- Chat window header: a new right-click entry; if no slot exists there, add a list slot in ui-chat's session header for plugin contributions (no agent-loop change).
- The wizard fixes three steps: ① pick a channel (only configured, enabled ones) → ② pick an entry (existing or "new persona") → ③ persona text (optional) + optional scheduled patrol. Confirming calls the existing `/api/pocket/bots` actions in order (`roleAdd`/`roleUpdate`/`bindSession`, optionally `patrolCreate`) to complete the binding.
- Reverse binding: the settings page's bot entry card "choose session" → session picker (reads the sessionController list) → bind or rebind.
- Menus reuse `ui-primitives`' `ContextMenu`; honoring the known traps: render nothing when closed, the open wrapper's `display: contents`, and `editable` gating in the composer scene.
- All client copy goes through locale-owned dictionaries + `t`; English sentence case.

### S2.8 Storage and compatibility

- No new `SessionEventMap` events (inbound media rides the existing `user/message` content blocks, persona rides `system/message`); `SESSION_FORMAT_VERSION` stays.
- `/api/pocket/bots` extends to the entry list (old fields keep channel-level semantics); a bindings route is added.
- The upgrade guide records: the bot entry model and API shape changes (externally perceptible).

### S2.9 Configuration

- `cordis.yml`'s `pocket:` node gains `progressUpdates`; patrols reuse the session timezone, no new configuration.

## [S3] Scope

- In scope: all of S2.1–S2.9; six channels (Telegram/Discord/Slack/QQ/WeChat official account/WhatsApp) media and group chats; tests and bilingual/upgrade-guide closure.
- Out of scope: cloud desktops/cloud execution, cross-bot collaboration dispatch and cross-review, email channels, outbound speech synthesis (TTS), media caches/proxies, unofficial protocol reverse engineering, a PWA-specific mobile wizard (the wizard targets the desktop web experience; PWA only needs to work).

## Tasks

- [x] T1: bots.json v2 entry model + v1 migration + supervisor connection reuse and chat→entry routing (covers: S2.1, S2.8) (depends: none)
- [x] T2: persona `systemPrompt` injection + settings-page entry/persona editing (covers: S2.1) (depends: T1)
- [x] T3: multipart helper + `BotHandle.sendMedia` + outbox media queue and `deliverables/presented` wiring (covers: S2.3) (depends: none)
- [x] T4: six-channel outbound media implementations and the degradation matrix (covers: S2.3) (depends: T3)
- [x] T5: inbound media parsing + attachments chain + voice transcription and degradation (covers: S2.2) (depends: T1)
- [x] T6: group @mention detection and the unified trigger rule (covers: S2.4) (depends: T1)
- [x] T7: long-task progress reports (covers: S2.5) (depends: T1)
- [x] T8: scheduled patrols (wizard option + entry-card management + `/patrol` command) (covers: S2.6) (depends: T1, T2)
- [x] T9: right-click binding wizard (session row + chat header) + reverse binding + bindings route (covers: S2.7) (depends: T1, T2)
- [x] T10: bilingual docs/upgrade guide/README + snapshot and coverage closure (depends: T1–T9)

## [S4] Acceptance

- Loading a v1 `bots.json` migrates to the default entry automatically; focused tests for existing pairing/commands/sending do not regress.
- Two entries on one channel with different personas: the two bound sessions' system prompts each contain their own persona without cross-talk (assert the prompt text).
- Telegram, Discord, WhatsApp each verified live: receive one image + one file → the session shows a `user/message` with the matching ref (model-visible); voice degrades to file storage without a provider.
- After the agent presents a file, the chat receives a file message; channels not supporting that media type receive degraded text.
- In a WhatsApp group, non-@ messages do not trigger; @ triggers and the @ segment stays out of the agent text.
- Turns exceeding `startAfterMs` receive progress messages every `intervalMs`, stopping when the turn ends.
- The wizard completes binding in three steps; the settings page rebinds in reverse; the closed right-click menu occupies no layout (the existing Menu trap regression point).
- `pnpm run typecheck`, focused tests, `test:coverage` (per-file 100%), `doc-sync` pass; new UI copy lives in the locale dictionaries.
- The upgrade guide contains the bot entry model and API change entries.

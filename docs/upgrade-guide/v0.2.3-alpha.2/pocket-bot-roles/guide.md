---
kind: upgrade-guide
description: "Pocket bot channels carry per-role entries with their own claim codes and personas; the bots API shape and the pairing flow change accordingly."
---

# Pocket bots pair per role, and the bots API gains roles

English | [中文](guide.zh.md)

## Change

Earlier releases stored one binding per bot channel and displayed one pairing code for the whole page. In the next release each channel keeps its credentials and carries one or more roles; every role has its own claim code, an optional persona, and its own session binding. The stored `pocket/bots.json` upgrades from version 1 to version 2 on first load: the old binding becomes the channel's default role and inherits the old pairing code, and the file is rewritten in place. The `/api/pocket/bots` list response replaces the top-level `pairingCode` and the channel-level `sessionId`/`chatId` fields with a `roles` array per channel, and the action set changes: `rotatePairing` now names a channel and `roleId`, and `roleAdd`, `roleUpdate`, `roleRemove`, `bindSession`, and `patrolCreate` join. A session can be bound by at most one role across channels. Pocket page users see one claim code per channel card instead of a page-level code; direct API callers are affected.

## Migration

1. Restart the app once: the store migrates automatically, and the old pairing code keeps working until it is consumed or rotated.
2. Read claim codes from the channel cards on the Pocket settings page (each card lists its roles' codes) and send `/start <code>` from the chat that should drive a role, as before.
3. Update API callers: read roles from `bots[].roles`, rotate codes with `rotatePairing` plus `channel` and `roleId`, and use `bindSession` with an empty `sessionId` to unbind.
4. Confirm on the Pocket settings page: each configured channel card lists at least one role with a claim code, and the roles render after upgrading.

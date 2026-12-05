---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-prism-core-message-source

English | [中文](2026-12-05-prism-core-message-source.zh.md)

## Summary

Prism core's curator report frames carry their own message-source variant, so a reader can tell a scheduled curator report from a human turn or another plugin's frame.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-prism-core-message-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-cron-source-retirement"
    after: "48e62ae803ec10827d2649cf27fdf0101af47321b78dda67db2091e007a1c055"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-cron-source-retirement"
    after: "1b8e6c9bab9fd8076fb142f19ef47e052bc053dfed7990cdc7c6f0bf577e5d2b"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-cron-source-retirement"
    after: "f5245297a020476561dac8240972513710c97bdd271f6be6e0eb15d948fbfbb6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-cron-source-retirement"
    after: "11e89923e6c15800a8deb3b62a296e0ee9837d7bf3d0a66d3eb301331174af8b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The change adds one `prism-core` member to the message-source union in four event roots and keeps every existing member in place, so historical logs read unchanged. A reader built before this change that encounters a stored `prism-core` source holds it as an unknown plugin source: the field is carried opaquely, and no reader behavior keys on the kind outside the frame builders that produce it, so the failure mode is absent behavior rather than corruption. Current readers accept every historical value unchanged because no member was removed or narrowed. The union stays merge-extensible by declaration (`MessageSourceMap`), no discriminator moves, and the Session header version is unchanged.

<a id="verification"></a>
## Verification

`pnpm run persistence-changes --check --json` passes clean after this record. `node node_modules/vitest/vitest.mjs run packages/prism/prism-core/tests` (95 tests) drives the frames end to end through the real `agent/pre-step` waterfall with a stub schedule service, asserting the appended frame's source kind and form; `packages/prism/prism-memory/tests` and `packages/prism/prism-wiki/tests` stay green with the source union extended.

<a id="dev-note"></a>
## Dev Note

None.

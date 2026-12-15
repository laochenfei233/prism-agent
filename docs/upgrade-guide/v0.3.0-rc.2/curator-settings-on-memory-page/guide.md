---
kind: upgrade-guide
description: "The curator settings section leaves Settings for the memory page, and @prism/prism-core/client drops its curator exports."
---

# Move curator settings to the memory page

English | [中文](guide.zh.md)

## Change

The daily memory and wiki curator controls previously lived in a Settings section named Knowledge curator (`settings.section` id `curator`), and `@prism/prism-core/client` exported `CURATOR_NS`, `CuratorSection`, `CuratorSectionProps`, `createCuratorApi`, `CuratorRequestError`, and `CuratorApi`. The settings now live under Memory → Daily patrol, and those client exports are removed. The Host routes `/api/prism-core/settings` and `/api/prism-core/settings-apply`, the `prism-core` settings keys, and the saved curator configuration are unchanged; a browser build that customizes the Settings page or imports the removed client exports is affected.

## Migration

1. Update any browser code that registered or imported the `curator` settings section. Read and write the curator settings through `POST /api/prism-core/settings` and `POST /api/prism-core/settings-apply` (the request and response JSON is unchanged) or through the memory page's Daily patrol tab instead of `createCuratorApi` and `CuratorSection`.
2. Remove `settings.curator` references from custom locale dictionaries and slot registrations; the memory page now owns the `prismMemory.panel` dictionary entries for the patrol panel.
3. Rebuild the Web client with `pnpm run build`, open the Memory sidebar panel, and select the Daily patrol tab. Confirm that the switches, run hour, and owned row states reflect the saved configuration, that saving applies on the next schedule tick, and that the Settings page no longer lists Knowledge curator.

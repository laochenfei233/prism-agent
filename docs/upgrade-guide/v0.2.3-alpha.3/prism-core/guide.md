---
kind: upgrade-guide
description: "Prism core consolidates the family's identity surfaces: the About section ships with the web composition from @prism/prism-core, the prism-about local plugin is retired, and the official brand client moves under the same package."
---

# Prism core replaces the prism-about plugin and carries the official brand

English | [中文](guide.zh.md)

## Change

The About settings section no longer ships as the local `prism-about` plugin. It now ships inside [`@prism/prism-core`](../../../../packages/prism/prism-core/README.md), the family's Host-side core package, which also carries the official brand surfaces the `@deepseek-ai/dsh-client-ui-brand-official` package used to own, the `/prism` family report, and the scheduled curator passes for the memory and wiki plugins. The desktop shell removes the stale `prism-about` bundle row from installed profiles on the next launch. Nothing else changes on the wire: the About section keeps its `about` settings id, its update-source switch, and its carrier-absent degradation, and the sidebar mark and home whale render as before.

## Migration

1. Restart the app once: the shell strips the retired `prism-about` entry from the profile's bundle list and the About section reappears from `@prism/prism-core`. No configuration changes.
2. Nothing to do for the brand surfaces: deployments that loaded the web composition keep the same sidebar mark and home page.
3. To schedule the daily curator passes, set `curatorHour` (0–23) on the `prism-core` row in a patch layer; unset stays off.
4. Code that imported `@deepseek-ai/dsh-client-ui-brand-official` (or its `./client` entry) imports `@prism/prism-core/client` instead; the plugin directory `plugins/prism-about` no longer exists, and downstream repos should delete their local copy rather than update it.

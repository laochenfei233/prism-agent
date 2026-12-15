# Prism core

English | [中文](prism-core.zh.md)

Prism core is the Prism family's Host-side core: the `ctx.prismCore` service reports which family members are loaded and schedules the daily curator passes that run the memory and wiki hygiene passes on the host schedule service, furnishing the reserved curator sessions with report frames this service produces. [`@prism/prism-core`](../../packages/prism/prism-core/README.md) owns the capability end to end — the family catalog, the `/prism` operator command, the schedule rows, and the client face with the About settings section and the official brand. This page records the `ctx.prismCore` Service Definition the hub exposes; the [package README](../../packages/prism/prism-core/README.md) owns the configuration and the operator-facing report.

Role map:

| Package | Owns | Service |
|---|---|---|
| [`prism-core`](../../packages/prism/prism-core/README.md) | The family catalog and `/prism` command, the daily curator rows for memory and wiki, the curator report frames, and the About and brand client surfaces | `ctx.prismCore` |

## Curator scheduling

Scheduling binds to the host schedule service structurally and stays off until `curatorHour` is set. One row per present sibling — `Prism memory curator` and `Prism wiki curator` — runs daily at the configured hour in the host time zone and targets one reserved session each. A delivery into a curator session runs that sibling's pass once and appends one report frame; the model then writes the operator digest. The rows are owned by title: an operator's own edits to a row are never rewritten, and turning the hour off deletes owned rows.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxprismcore--prismcoreservice"></a>

### `ctx.prismCore` — `PrismCoreService`

The Prism family's Host-side core service.

```ts cordis-catalog
/**
 * The curator choices this deployment runs with.
 * @returns the enabled switch, the configured hour, and the wiki auto-review switch.
 */
curatorSettings(): { readonly enabled: boolean readonly hour: number readonly wikiAutoReview: boolean readonly wikiPromotion: boolean }

/**
 * The known Prism members with their live presence on this context.
 * @returns one entry per family member, in presentation order.
 */
family(): PrismFamilyEntry[]

/**
 * The curator sessions the owned rows reserved.
 * @returns the reserved session ids, memory first, without an absent row.
 */
curatorSessions(): readonly SessionId[]

/**
 * Drive every sibling row to its configured state; concurrent callers chain
 * behind one in-flight ensure, so two overlapping reads can never both
 * create an owned row. A failure is logged and otherwise dropped, because
 * scheduling must never break the plugin. This is the entry the
 * `loader/volatile-update` event re-arms through.
 */
ensureCuratorRows(): Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/prism/prism-core/src/service.ts`](../../packages/prism/prism-core/src/service.ts)
<!-- END GENERATED cordis-surface -->

# Prism core

[English](prism-core.md) | 中文

Prism core 是 Prism 家族的 Host 侧核心：`ctx.prismCore` 服务汇报哪些家族成员已加载，并调度每日 Curator pass——在宿主 schedule 服务上运行 memory 与 wiki 的卫生 pass，向保留的 Curator 会话投递本服务生成的报告帧。[`@prism/prism-core`](../../packages/prism/prism-core/README.zh.md) 端到端拥有该能力——家族目录、`/prism` 操作员命令、schedule 行，以及带「关于」设置节与官方品牌的客户端面。本页记录 hub 暴露的 `ctx.prismCore` Service Definition；[包 README](../../packages/prism/prism-core/README.zh.md) 拥有配置与面向操作员的报告。

角色映射：

| 包 | 拥有 | 服务 |
|---|---|---|
| [`prism-core`](../../packages/prism/prism-core/README.zh.md) | 家族目录与 `/prism` 命令、memory 与 wiki 的每日 Curator 行、Curator 报告帧，以及「关于」与品牌的客户端面 | `ctx.prismCore` |

## Curator 调度

调度以结构化方式绑定宿主 schedule 服务，在设置 `curatorHour` 之前保持关闭。每个在场的兄弟一行——`Prism memory curator` 与 `Prism wiki curator`——每天在配置的小时（宿主时区）运行，各自指向一个保留会话。投递进 Curator 会话时运行该兄弟的 pass 一次并追加一帧报告；随后模型撰写操作员摘要。行由标题拥有：操作员对行的修改绝不被重写，关闭小时会删除自有行。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [SessionId](core.zh.md)

Source: [`packages/prism/prism-core/src/service.ts`](../../packages/prism/prism-core/src/service.ts)
<!-- END GENERATED cordis-surface -->

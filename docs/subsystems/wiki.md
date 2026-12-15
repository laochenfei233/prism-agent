# Wiki vault

English | [中文](wiki.zh.md)

The wiki vault is the Prism knowledge layer: a per-Workspace directory of interlinked markdown pages that the model ingests from raw sources, authors through tools, and answers from later, with a rebuildable SQLite full-text cache behind the reads. [`@prism/prism-wiki`](../../packages/prism/prism-wiki/README.md) owns the capability end to end — the vault directory, the generated catalog and log, the five model-facing tools, the `/wiki` operator command, and the Web Knowledge page. This page records the `ctx.wikiVault` Service Definition the hub exposes; the [package README](../../packages/prism/prism-wiki/README.md) owns the vault layout, configuration, and tool schemas.

Role map:

| Package | Owns | Service |
|---|---|---|
| [`prism-wiki`](../../packages/prism/prism-wiki/README.md) | The vault directory and its generated catalog, the five model-facing wiki tools, the `/wiki` command, and the Web Knowledge page | `ctx.wikiVault` |

## Vault layers

The vault is three layers with one owner each. `raw/` holds immutable sources that the plugin registers once and refuses to overwrite. `wiki/` holds the pages the model authors through `wiki_write`. `AGENTS.md` holds the vault's own conventions, seeded once from the shipped template and never regenerated, so the human and the model co-own the vault from then on.

Writes are atomic and serialized per vault instance: a write replaces one whole page, appends one dated entry to `log.md`, regenerates `index.md`, and refreshes the full-text cache. Two processes over one vault are not arbitrated, so a profile runs one hub per vault directory.

## Sources and retrieval

A source is registered with its path relative to `raw/` and never rewritten; pages cite sources by those paths. Retrieval reads the SQLite cache that the vault rebuilds from the `wiki/` directory, so a lost cache is recoverable by replaying the pages, and search answers from the cache rather than scanning files.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxwikivault--wikivaultservice"></a>

### `ctx.wikiVault` — `WikiVaultService`

The markdown knowledge vault. Each write is atomic, each read observes a whole file, and mutating operations on one instance serialize; two processes over one vault are not arbitrated.

```ts cordis-catalog
/**
 * Mark a session as owing the vault schema, so its next step carries it. A
 * session that already received the frame is never marked again.
 * @param agent - The calling session's agent, when the call has one.
 */
noteSchemaDue(agent: Agent | undefined): void

/**
 * Record that an agent wrote to the wiki during the active turn so turn-end
 * candidate capture does not re-propose work already compiled.
 * @param agent - The calling session's agent, when the call has one.
 */
noteTurnWrite(agent: Agent | undefined): void

/**
 * Resolve the vault root, or fail loudly when the deployment set none.
 * @returns The absolute vault directory.
 */
vaultRoot(): string

/**
 * Open the vault on first use: create the layout when absent, then open the
 * search cache and candidate store. Idempotent, and concurrent callers share one attempt.
 * @returns The opened vault files.
 */
async ready(): Promise<VaultFiles>

/**
 * Search the vault, reconciling the cache against the files first and applying
 * metadata/short-token fallback when the query includes terms shorter than 3 chars.
 * @param query - Literal query text.
 * @param filter - Narrowing applied on top of the query.
 * @returns Ranked hits, never more than the configured cap.
 */
async search(query: string, filter: WikiSearchFilter): Promise<readonly WikiSearchHit[]>

/**
 * Run the deterministic multi-signal Knowledge Router over the vault.
 * @param request - Incoming query, optional workspace, exclusions, and budgets.
 * @returns Ranked hits and packed progressive-disclosure preview text.
 */
async route(request: WikiRouteRequest): Promise<WikiRouteResult>

/**
 * Read the declarative route table `<vaultRoot>/routes.yml`.
 * @returns Parsed rules and optimistic revision (null when absent).
 */
async routes(): Promise<WikiRoutesDocument>

/**
 * Validate and store `<vaultRoot>/routes.yml` with optimistic concurrency.
 * @param rules - Complete rule list to store.
 * @param expectedRevision - Optional expected revision (`null` asserts file absence).
 * @returns Stored rules and new revision.
 */
async saveRoutes(rules: readonly WikiRouteRule[], expectedRevision?: string | null): Promise<WikiRoutesDocument>

/**
 * Read one page together with its links, backlinks, and cited sources.
 * @param path - Vault-relative page identity.
 * @returns The page and its relations.
 */
async read(path: WikiPagePath): Promise<WikiPageView>

/**
 * Create or replace one page, refreshing the catalog, the log, and the cache.
 * @param draft - The page to store.
 * @returns The stored page.
 */
async write(draft: WikiPageDraft): Promise<WikiPage>

/**
 * Delete one wiki page, refreshing `index.md` and `log.md`.
 * @param path - Vault-relative page identity.
 * @param expectedRevision - Optional revision the caller loaded.
 * @returns nothing.
 */
async deletePage(path: WikiPagePath, expectedRevision?: string): Promise<void>

/**
 * Rename or move one wiki page, updating incoming wikilinks and `contradicts` references.
 * @param fromPath - Existing vault-relative page path.
 * @param toPath - Destination vault-relative page path.
 * @param expectedRevision - Optional revision of `fromPath`.
 * @returns The stored renamed page and updated referrer paths.
 */
async renamePage(fromPath: WikiPagePath, toPath: WikiPagePath, expectedRevision?: string): Promise<WikiRenameResult>

/**
 * List every raw source with the pages that cite it.
 * @returns One view per source, ordered by path.
 */
async sources(): Promise<readonly WikiSourceView[]>

/**
 * Read a bounded slice of one raw source.
 * @param path - Source identity relative to `raw/`.
 * @param maxChars - Caller-requested bound; the configured cap still applies.
 * @returns The text and whether the bound truncated it.
 */
async readSource(path: WikiSourcePath, maxChars?: number): Promise<{ text: string; truncated: boolean }>

/**
 * Register a new raw source.
 * @param path - Source identity relative to `raw/`.
 * @param text - Source text.
 * @returns The registered source's view.
 */
async addSource(path: WikiSourcePath, text: string): Promise<WikiSourceView>

/**
 * Report the pages already citing one source, refusing a source nothing cites.
 * @param path - Source identity relative to `raw/`.
 * @returns The citing pages.
 */
async confirmIntegrated(path: WikiSourcePath): Promise<readonly WikiPagePath[]>

/**
 * Health-check the whole vault.
 * @returns Counts and findings.
 */
async lint(): Promise<WikiLintReport>

/**
 * Vault statistics.
 * @returns Counts and the newest log heading.
 */
async status(): Promise<WikiVaultStatus>

/**
 * Discard the search cache and rebuild it from the files.
 * @returns A promise that settles once the rebuild finished.
 */
async rebuildIndex(): Promise<void>

/**
 * The newest log entry headings.
 * @param limit - How many entries to return.
 * @returns Headings, newest first.
 */
async logTail(limit: number): Promise<readonly string[]>

/**
 * The vault schema as authored in the vault.
 * @returns The `AGENTS.md` text.
 */
async schema(): Promise<string>

/**
 * The vault schema paired with its optimistic concurrency revision.
 * @returns `AGENTS.md` text and SHA-256 revision.
 */
async schemaDocument(): Promise<WikiSchemaDocument>

/**
 * Replace `<vaultRoot>/AGENTS.md` atomically, enforcing `maxPageChars` and `expectedRevision`.
 * @param text - Replacement schema markdown.
 * @param expectedRevision - Optional revision the caller loaded.
 * @returns Updated schema document with its new revision.
 */
async saveSchema(text: string, expectedRevision?: string): Promise<WikiSchemaDocument>

/**
 * List every review candidate awaiting or past operator approval, newest first.
 * @returns Stored candidate records.
 */
async candidates(): Promise<readonly WikiReviewCandidate[]>

/**
 * Whether `wiki_write` refuses a page carrying transient-progress wording,
 * per the `progressWriteGate` config.
 * @returns the gate state.
 */
progressWriteGate(): boolean

/**
 * Queue one pending review candidate. Callers that file from the Knowledge
 * page omit the origin fields and the entry lands as a standalone manual
 * note; `wiki_flag` and the memory curator pass through prism-core pass
 * their own origin and referent.
 * @param input - Title, summary text, optional workspace, and the caller's origin.
 * @returns The stored pending candidate.
 */
async addCandidate(input: { readonly title: string readonly summary: string readonly workspace?: string | null readonly sourceKind?: WikiCandidateSourceKind readonly sourceRef?: string | null }): Promise<WikiReviewCandidate>

/**
 * Dismiss a pending review candidate without launching any agent.
 * @param id - Candidate identifier.
 * @param note - Optional dismissal reason.
 * @returns The updated `rejected` candidate.
 */
async dismissCandidate(id: string, note?: string | null): Promise<WikiReviewCandidate>

/**
 * Launch an independent Review-Compiler Agent session after explicit user approval.
 * @param request - Target candidate, raw source, lint pass, or wiki query.
 * @returns Created session id (and approved candidate id when applicable).
 */
async dispatchReview(request: WikiReviewDispatchRequest): Promise<WikiReviewDispatchResult>
```

Types: [Agent](core.md)

Source: [`packages/prism/prism-wiki/src/service.ts`](../../packages/prism/prism-wiki/src/service.ts)
<!-- END GENERATED cordis-surface -->

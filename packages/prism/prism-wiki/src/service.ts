/**
 * The wiki vault service (`ctx.wikiVault`): opens the vault, answers the page,
 * source, search, routing, candidate, review-dispatch, and lint operations
 * shared by the tools, the operator command, and the Web routes, injects
 * routed knowledge and the vault schema into agent runs, and captures
 * substantive turns as pending review candidates without hidden LLM calls.
 *
 * The service owns no hidden model call. Automatic routing and turn-end
 * candidate capture are strictly deterministic; an independent Review-Compiler
 * Agent session is launched only after explicit operator approval.
 * @module @prism/prism-wiki
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, AgentOptions, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type AgentDefaultModel from '@deepseek-ai/dsh-agent-default-model'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, ContextSnapshotSection, Message, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { VaultFiles, WikiVaultError, extractWikiLinks, lintVault } from './vault.ts'
import { WikiSearchIndex, type WikiSearchEntry } from './search.ts'
import {
  extractInjectedWikiPaths,
  fallbackMetadataSearch,
  hasShortQueryToken,
  routePages,
} from './router.ts'
import { WikiCandidateError, WikiCandidateStore } from './candidates.ts'
import type {
  WikiCandidateSourceKind,
  WikiLintReport,
  WikiPage,
  WikiPageDraft,
  WikiPagePath,
  WikiPageView,
  WikiRenameResult,
  WikiReviewCandidate,
  WikiReviewDispatchRequest,
  WikiReviewDispatchResult,
  WikiRouteRequest,
  WikiRouteResult,
  WikiRouteRule,
  WikiRoutesDocument,
  WikiSchemaDocument,
  WikiSearchFilter,
  WikiSearchHit,
  WikiSourcePath,
  WikiSourceView,
  WikiVaultStatus,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The markdown knowledge vault this deployment maintains. */
    wikiVault: WikiVaultService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'prism-wiki': { kind: 'prism-wiki' } & ContextFormed
  }
}

/**
 * Whether one session is a Prism-core curator session, read structurally from
 * the core service's reserved list; the vault never treats such a session's
 * turns as page candidates. Without the core service every session stays
 * eligible.
 * @param ctx - the vault service's owning context.
 * @param sessionId - the session to classify.
 * @returns whether the session is a reserved curator session.
 */
function isCuratorSession(ctx: Context, sessionId: string): boolean {
  const core: unknown = ctx.get('prismCore')
  if (core === undefined || typeof core !== 'object') return false
  const sessions = (core as { curatorSessions?: () => readonly unknown[] }).curatorSessions
  if (typeof sessions !== 'function') return false
  return sessions.call(core).some(id => String(id) === sessionId)
}

/**
 * Prompt-section order for the wiki protocol. `getSectionOrder()` only knows
 * repository-allocated names, so this plugin claims a slot inside the tool
 * guidance band, between the goal section (2400) and workflow (2600).
 */
const WIKI_SECTION_ORDER = 2550

/** Directory plugin-private state lives in, hidden from Obsidian and from git. */
const STATE_DIRECTORY = '.wiki'

/** Maximum injected paths retained in one session projection snapshot. */
const MAX_TRACKED_INJECTIONS = 256

/** Marker distinguishing the once-per-session vault schema frame. */
const SCHEMA_MARKER = '<prism-wiki-schema>'

/** Shipped protocol section: the vault's mechanics, never its domain conventions. */
export const DEFAULT_PROTOCOL = [
  'A wiki vault is a persistent, interlinked body of markdown pages that is compiled once and kept current, instead of being re-derived per question.',
  'Three layers: `raw/` holds immutable sources; `wiki/` holds the pages you own; `AGENTS.md` holds this vault\'s conventions.',
  'Relevant pages may be routed into your turn inside `<prism-wiki-context>` blocks, and this vault\'s conventions are handed to you once per session; follow them for every page you write.',
  'Ingest: read a source with `wiki_source`, then write or revise every page it changes with `wiki_write`. One source commonly touches several pages.',
  'Query: find pages with `wiki_search`, read them with `wiki_read`, and answer from them. A good answer is worth filing back as a page.',
  'Lint: run `wiki_lint` periodically and act on what it reports.',
].join(' ')

/** Deployment-owned vault choices. */
export interface Config {
  /** Absolute vault directory; unset means the plugin refuses to operate. */
  vaultRoot: Volatile<string | undefined>
  /** Static system-prompt text describing the vault mechanics. */
  protocolSection: Volatile<string>
  /** Whether the vault schema may be delivered to the model. */
  schemaDeliveryEnabled: Volatile<boolean>
  /** Hard cap on `wiki_search` results, including a model-requested limit. */
  maxSearchResults: Volatile<number>
  /** Character cap on one source read. */
  maxSourceChars: Volatile<number>
  /** Character cap on one page body write. */
  maxPageChars: Volatile<number>
  /** Whether `agent/pre-step` automatically routes and injects matching wiki pages. */
  autoRouteEnabled: Volatile<boolean>
  /** Maximum pages one automatic or explicit route pass may return. */
  autoRouteMaxPages: Volatile<number>
  /** Maximum characters one routed `<prism-wiki-context>` frame may occupy. */
  autoRouteMaxChars: Volatile<number>
  /** Whether `agent/turn-stopping` records substantive turns as pending review candidates. */
  captureCandidatesOnTurnEnd: Volatile<boolean>
  /** Minimum combined user + assistant character count before a turn is recorded as a candidate. */
  candidateMinChars: Volatile<number>
  /** Maximum retained `pending` review candidates before evicting the oldest pending entry. */
  maxPendingCandidates: Volatile<number>
  /** Character cap enforced on one stored candidate summary. */
  maxCandidateChars: Volatile<number>
  /** Whether `wiki_write` refuses a page whose title or body carries transient-progress wording. */
  progressWriteGate: Volatile<boolean>
  /** Calendar days after which a `current` page reports stale in lint; `0` (the default) never reports staleness. */
  freshnessDays: Volatile<number>
}

/** A wiki operation that cannot proceed on the current configuration or vault. */
export class WikiError extends Error {
  /**
   * @param message - Operator-facing description of the failure.
   * @param code - Stable machine-readable discriminant.
   */
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'WikiError'
  }
}

/** Durable session projection state folded from committed `prism-wiki` tail messages. */
interface WikiProjectionState {
  readonly injectedPages: string[]
  readonly schemaDelivered: boolean
  readonly compactions: number
}

/** Process-local fallback tracking used when `sessionProjections` is absent or before commit. */
interface LocalSessionState {
  readonly injectedPages: Set<string>
  schemaDelivered: boolean
  compactions: number
}

/** Schema validating persisted `prismWiki` projection state. */
const wikiProjectionSchema = zod.object({
  injectedPages: zod.array(zod.string()),
  schemaDelivered: zod.boolean(),
  compactions: zod.number().int().min(0),
})

/**
 * The markdown knowledge vault. Each write is atomic, each read observes a whole
 * file, and mutating operations on one instance serialize; two processes over
 * one vault are not arbitrated.
 */
export class WikiVaultService extends Service {
  /** Services required before the vault can be served. */
  static readonly inject = ['systemPrompt'] as const

  /** Validated deployment configuration. */
  static readonly Config = z.object({
    vaultRoot: z.string().volatile(),
    protocolSection: z.string().default(DEFAULT_PROTOCOL).volatile(),
    schemaDeliveryEnabled: z.boolean().default(true).volatile(),
    maxSearchResults: z.number().step(1).min(1).default(6).volatile(),
    maxSourceChars: z.number().step(1).min(1).default(40_000).volatile(),
    maxPageChars: z.number().step(1).min(1).default(200_000).volatile(),
    autoRouteEnabled: z.boolean().default(true).volatile(),
    autoRouteMaxPages: z.number().step(1).min(1).default(5).volatile(),
    autoRouteMaxChars: z.number().step(1).min(500).default(6_000).volatile(),
    captureCandidatesOnTurnEnd: z.boolean().default(true).volatile(),
    candidateMinChars: z.number().step(1).min(50).default(400).volatile(),
    maxPendingCandidates: z.number().step(1).min(1).default(50).volatile(),
    maxCandidateChars: z.number().step(1).min(200).default(8_000).volatile(),
    progressWriteGate: z.boolean().default(true).volatile(),
    freshnessDays: z.number().step(1).min(0).default(0).volatile(),
  })

  private files: VaultFiles | undefined
  private index: WikiSearchIndex | undefined
  private candidateStore: WikiCandidateStore | undefined
  private opening: Promise<VaultFiles> | undefined
  private projectionHandle: ProjectionHandle<WikiProjectionState> | undefined
  private agentRegistry: AgentRegistry | undefined
  private defaultModel: AgentDefaultModel | undefined

  /** Sessions whose next step still owes them the vault schema. */
  private readonly schemaPending = new WeakSet<Agent>()
  /** Process-local fallback and pre-commit dedupe state per live agent. */
  private readonly localState = new WeakMap<Agent, LocalSessionState>()
  /** Agents that called `wiki_write` during the active turn, skipped at turn-end capture. */
  private readonly turnWroteWiki = new WeakSet<Agent>()
  /** Sessions launched by `dispatchReview`, excluded from turn-end candidate capture. */
  private readonly reviewSessions = new Set<string>()

  /**
   * @param ctx - Owning Cordis context.
   * @param config - Validated deployment configuration.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'wikiVault')
    this.config = config
  }

  private readonly config: Config

  /**
   * Register the protocol section, optional sibling bindings, the per-step
   * routing/schema tail-frame listener, and the turn-end candidate capture hook.
   * @returns nothing.
   */
  [Service.init](): void {
    this.ctx.systemPrompt.section({
      name: 'prism-wiki',
      order: WIKI_SECTION_ORDER,
      text: () => this.config.protocolSection.get(),
    })

    const projectionFiber = this.ctx.inject(['sessionProjections'], async (childCtx) => {
      const handle = await childCtx.sessionProjections.register({
        key: 'prismWiki',
        stateVersion: 1,
        stateSchema: wikiProjectionSchema,
        init: () => ({ injectedPages: [], schemaDelivered: false, compactions: 0 }),
        apply: (state, event) => {
          const eventType: string = event.type
          if (eventType === 'compaction/summary') {
            return { injectedPages: [], schemaDelivered: false, compactions: state.compactions + 1 }
          }
          if (event.type !== 'user/message' || event.data.source.kind !== 'prism-wiki') return state
          const text = messageText(event.data)
          const added = extractInjectedWikiPaths(text)
          const hasSchema = text.includes(SCHEMA_MARKER)
          if (added.length === 0 && !hasSchema) return state
          const merged = new Set(state.injectedPages)
          for (const path of added) merged.add(path)
          return {
            injectedPages: [...merged].slice(-MAX_TRACKED_INJECTIONS),
            schemaDelivered: state.schemaDelivered || hasSchema,
            compactions: state.compactions,
          }
        },
      })
      this.projectionHandle = handle
      childCtx.effect(() => () => { this.projectionHandle = undefined }, 'prismWiki.projectionRelease')
    })
    this.ctx.effect(() => () => projectionFiber.dispose(), 'prismWiki.projectionBinding')

    const agentsFiber = this.ctx.inject(['agents'], (childCtx) => {
      this.agentRegistry = childCtx.agents
      childCtx.effect(() => () => { this.agentRegistry = undefined }, 'prismWiki.agentsRelease')
    })
    this.ctx.effect(() => () => agentsFiber.dispose(), 'prismWiki.agentsBinding')

    const defaultModelFiber = this.ctx.inject(['agentDefaultModel'], (childCtx) => {
      this.defaultModel = childCtx.agentDefaultModel
      childCtx.effect(() => () => { this.defaultModel = undefined }, 'prismWiki.defaultModelRelease')
    })
    this.ctx.effect(() => () => defaultModelFiber.dispose(), 'prismWiki.defaultModelBinding')

    this.ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted) return decision
      const frame = await this.buildPreStepFrame(agent, decision.messages)
      if (frame === null) return decision
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text: frame.text }],
            source: { kind: 'prism-wiki', form: 'snapshot', sections: frame.sections },
          }),
        ],
      }
    })

    this.ctx.on('agent/turn-stopping', async ({ agent, signal }): Promise<void> => {
      if (signal.aborted) return
      await this.captureTurnCandidate(agent)
    })
  }

  /**
   * Mark a session as owing the vault schema, so its next step carries it. A
   * session that already received the frame is never marked again.
   * @param agent - The calling session's agent, when the call has one.
   */
  noteSchemaDue(agent: Agent | undefined): void {
    if (agent === undefined) return
    if (!this.config.schemaDeliveryEnabled.get()) return
    if (this.sessionTracking(agent).schemaDelivered) return
    this.schemaPending.add(agent)
  }

  /**
   * Record that an agent wrote to the wiki during the active turn so turn-end
   * candidate capture does not re-propose work already compiled.
   * @param agent - The calling session's agent, when the call has one.
   */
  noteTurnWrite(agent: Agent | undefined): void {
    if (agent === undefined) return
    this.turnWroteWiki.add(agent)
  }

  /**
   * Resolve the vault root, or fail loudly when the deployment set none.
   * @returns The absolute vault directory.
   */
  vaultRoot(): string {
    const root = this.config.vaultRoot.get()
    if (root === undefined || root === '') {
      throw new WikiError(
        'no vault root: set vaultRoot on the prism-wiki row, for example vaultRoot: !!js dshHomePath(\'knowledge\')',
        'PRISM_WIKI_NO_VAULT_ROOT',
      )
    }
    return root
  }

  /**
   * Open the vault on first use: create the layout when absent, then open the
   * search cache and candidate store. Idempotent, and concurrent callers share one attempt.
   * @returns The opened vault files.
   */
  async ready(): Promise<VaultFiles> {
    if (this.files !== undefined) return this.files
    this.opening ??= this.open()
    return await this.opening
  }

  private async open(): Promise<VaultFiles> {
    const root = this.vaultRoot()
    const files = new VaultFiles(root)
    await files.ensureLayout()
    const index = new WikiSearchIndex(join(root, STATE_DIRECTORY, 'index.db'))
    const candidateStore = new WikiCandidateStore(join(root, STATE_DIRECTORY, 'candidates.json'))
    this.files = files
    this.index = index
    this.candidateStore = candidateStore
    this.ctx.effect(() => async () => {
      await index.close()
    }, 'prismWiki.searchClose')
    return files
  }

  /**
   * Search the vault, reconciling the cache against the files first and applying
   * metadata/short-token fallback when the query includes terms shorter than 3 chars.
   * @param query - Literal query text.
   * @param filter - Narrowing applied on top of the query.
   * @returns Ranked hits, never more than the configured cap.
   */
  async search(query: string, filter: WikiSearchFilter): Promise<readonly WikiSearchHit[]> {
    const files = await this.ready()
    const index = this.requireIndex()
    const limit = Math.min(filter.limit, this.config.maxSearchResults.get())
    const pageEntries = await files.listPageEntries()
    await index.reconcile(toSearchEntries(pageEntries))
    const hits = await index.search(query, { ...filter, limit })
    if (query.trim() === '' || hits.length >= limit || !hasShortQueryToken(query)) return hits
    const seen = new Set<string>(hits.map(hit => hit.path))
    const extra = fallbackMetadataSearch(pageEntries.map(entry => entry.page), query, { ...filter, limit })
      .filter(hit => !seen.has(hit.path))
    return [...hits, ...extra].slice(0, limit)
  }

  /**
   * Run the deterministic multi-signal Knowledge Router over the vault.
   * @param request - Incoming query, optional workspace, exclusions, and budgets.
   * @returns Ranked hits and packed progressive-disclosure preview text.
   */
  async route(request: WikiRouteRequest): Promise<WikiRouteResult> {
    const files = await this.ready()
    const index = this.requireIndex()
    const pageEntries = await files.listPageEntries()
    const pages = pageEntries.map(entry => entry.page)
    const { rules } = await files.readRoutes()
    const maxPages = Math.min(request.maxPages ?? this.config.autoRouteMaxPages.get(), this.config.autoRouteMaxPages.get())
    const maxChars = Math.min(request.maxChars ?? this.config.autoRouteMaxChars.get(), this.config.autoRouteMaxChars.get())
    let ftsHits: readonly WikiSearchHit[] = []
    if (request.query.trim() !== '' && pages.length > 0) {
      await index.reconcile(toSearchEntries(pageEntries))
      ftsHits = await index.search(request.query, { limit: Math.max(maxPages, this.config.maxSearchResults.get()) })
    }
    return routePages(pages, rules, { ...request, maxPages, maxChars }, ftsHits)
  }

  /**
   * Read the declarative route table `<vaultRoot>/routes.yml`.
   * @returns Parsed rules and optimistic revision (null when absent).
   */
  async routes(): Promise<WikiRoutesDocument> {
    return await (await this.ready()).readRoutes()
  }

  /**
   * Validate and store `<vaultRoot>/routes.yml` with optimistic concurrency.
   * @param rules - Complete rule list to store.
   * @param expectedRevision - Optional expected revision (`null` asserts file absence).
   * @returns Stored rules and new revision.
   */
  async saveRoutes(rules: readonly WikiRouteRule[], expectedRevision?: string | null): Promise<WikiRoutesDocument> {
    return await (await this.ready()).writeRoutes(rules, expectedRevision)
  }

  /**
   * Read one page together with its links, backlinks, and cited sources.
   * @param path - Vault-relative page identity.
   * @returns The page and its relations.
   */
  async read(path: WikiPagePath): Promise<WikiPageView> {
    const files = await this.ready()
    const entries = await files.listPageEntries()
    const page = await files.readPage(path)
    const links = resolveLinks(page.body, entries.map(entry => entry.page))
    const backlinks = entries
      .filter(entry => resolveLinks(entry.page.body, [page]).includes(path))
      .map(entry => entry.page.path)
    return { page, links, backlinks, sources: page.frontmatter.sources }
  }

  /**
   * Create or replace one page, refreshing the catalog, the log, and the cache.
   * @param draft - The page to store.
   * @returns The stored page.
   */
  async write(draft: WikiPageDraft): Promise<WikiPage> {
    const files = await this.ready()
    const body = enforceChars(draft.body, this.config.maxPageChars.get(), 'page body')
    return await files.writePage({ ...draft, body }, 'write')
  }

  /**
   * Delete one wiki page, refreshing `index.md` and `log.md`.
   * @param path - Vault-relative page identity.
   * @param expectedRevision - Optional revision the caller loaded.
   * @returns nothing.
   */
  async deletePage(path: WikiPagePath, expectedRevision?: string): Promise<void> {
    await (await this.ready()).deletePage(path, expectedRevision)
  }

  /**
   * Rename or move one wiki page, updating incoming wikilinks and `contradicts` references.
   * @param fromPath - Existing vault-relative page path.
   * @param toPath - Destination vault-relative page path.
   * @param expectedRevision - Optional revision of `fromPath`.
   * @returns The stored renamed page and updated referrer paths.
   */
  async renamePage(fromPath: WikiPagePath, toPath: WikiPagePath, expectedRevision?: string): Promise<WikiRenameResult> {
    return await (await this.ready()).renamePage(fromPath, toPath, expectedRevision)
  }

  /**
   * List every raw source with the pages that cite it.
   * @returns One view per source, ordered by path.
   */
  async sources(): Promise<readonly WikiSourceView[]> {
    const files = await this.ready()
    const paths = await files.listSources()
    const pages = (await files.listPageEntries()).map(entry => entry.page)
    return paths.map((path) => {
      const citing = pages.filter(page => page.frontmatter.sources.includes(path)).map(page => page.path)
      return { path, integrated: citing.length > 0, pages: citing }
    })
  }

  /**
   * Read a bounded slice of one raw source.
   * @param path - Source identity relative to `raw/`.
   * @param maxChars - Caller-requested bound; the configured cap still applies.
   * @returns The text and whether the bound truncated it.
   */
  async readSource(path: WikiSourcePath, maxChars?: number): Promise<{ text: string; truncated: boolean }> {
    const files = await this.ready()
    return await files.readSource(path, Math.min(maxChars ?? this.config.maxSourceChars.get(), this.config.maxSourceChars.get()))
  }

  /**
   * Register a new raw source.
   * @param path - Source identity relative to `raw/`.
   * @param text - Source text.
   * @returns The registered source's view.
   */
  async addSource(path: WikiSourcePath, text: string): Promise<WikiSourceView> {
    const files = await this.ready()
    await files.addSource(path, enforceChars(text, this.config.maxSourceChars.get(), 'source text'))
    return { path, integrated: false, pages: [] }
  }

  /**
   * Report the pages already citing one source, refusing a source nothing cites.
   * @param path - Source identity relative to `raw/`.
   * @returns The citing pages.
   */
  async confirmIntegrated(path: WikiSourcePath): Promise<readonly WikiPagePath[]> {
    const all = await this.sources()
    const found = all.find(source => source.path === path)
    if (found === undefined) {
      throw new WikiError(`no such raw source: ${path}`, 'PRISM_WIKI_SOURCE_NOT_FOUND')
    }
    if (!found.integrated) {
      throw new WikiError(
        `no page cites ${path} yet: write the pages this source changes, then confirm again`,
        'PRISM_WIKI_SOURCE_NOT_INTEGRATED',
      )
    }
    return found.pages
  }

  /**
   * Health-check the whole vault.
   * @returns Counts and findings.
   */
  async lint(): Promise<WikiLintReport> {
    const files = await this.ready()
    const entries = await files.listPageEntries()
    const freshnessDays = this.config.freshnessDays.get()
    return lintVault(
      entries.map(entry => entry.page),
      await files.listSources(),
      await files.listUnreadablePages(),
      freshnessDays > 0 ? { staleDays: freshnessDays } : {},
    )
  }

  /**
   * Vault statistics.
   * @returns Counts and the newest log heading.
   */
  async status(): Promise<WikiVaultStatus> {
    const files = await this.ready()
    const entries = await files.listPageEntries()
    const sources = await this.sources()
    const tail = await files.logTail(1)
    return {
      vaultRoot: this.vaultRoot(),
      pages: entries.length,
      sources: sources.length,
      pendingSources: sources.filter(source => !source.integrated).length,
      lastLogEntry: tail[0] ?? null,
    }
  }

  /**
   * Discard the search cache and rebuild it from the files.
   * @returns A promise that settles once the rebuild finished.
   */
  async rebuildIndex(): Promise<void> {
    const files = await this.ready()
    const index = this.requireIndex()
    await index.rebuild(toSearchEntries(await files.listPageEntries()))
  }

  /**
   * The newest log entry headings.
   * @param limit - How many entries to return.
   * @returns Headings, newest first.
   */
  async logTail(limit: number): Promise<readonly string[]> {
    return await (await this.ready()).logTail(limit)
  }

  /**
   * The vault schema as authored in the vault.
   * @returns The `AGENTS.md` text.
   */
  async schema(): Promise<string> {
    return await (await this.ready()).readSchema()
  }

  /**
   * The vault schema paired with its optimistic concurrency revision.
   * @returns `AGENTS.md` text and SHA-256 revision.
   */
  async schemaDocument(): Promise<WikiSchemaDocument> {
    return await (await this.ready()).readSchemaWithRevision()
  }

  /**
   * Replace `<vaultRoot>/AGENTS.md` atomically, enforcing `maxPageChars` and `expectedRevision`.
   * @param text - Replacement schema markdown.
   * @param expectedRevision - Optional revision the caller loaded.
   * @returns Updated schema document with its new revision.
   */
  async saveSchema(text: string, expectedRevision?: string): Promise<WikiSchemaDocument> {
    const files = await this.ready()
    const bounded = enforceChars(text, this.config.maxPageChars.get(), 'schema')
    return await files.writeSchema(bounded, expectedRevision)
  }

  /**
   * List every review candidate awaiting or past operator approval, newest first.
   * @returns Stored candidate records.
   */
  async candidates(): Promise<readonly WikiReviewCandidate[]> {
    await this.ready()
    return await this.requireCandidates().list()
  }

  /**
   * Whether `wiki_write` refuses a page carrying transient-progress wording,
   * per the `progressWriteGate` config.
   * @returns the gate state.
   */
  progressWriteGate(): boolean {
    return this.config.progressWriteGate.get()
  }

  /**
   * Queue one pending review candidate. Callers that file from the Knowledge
   * page omit the origin fields and the entry lands as a standalone manual
   * note; `wiki_flag` and the memory curator pass through prism-core pass
   * their own origin and referent.
   * @param input - Title, summary text, optional workspace, and the caller's origin.
   * @returns The stored pending candidate.
   */
  async addCandidate(input: {
    readonly title: string
    readonly summary: string
    readonly workspace?: string | null
    readonly sourceKind?: WikiCandidateSourceKind
    readonly sourceRef?: string | null
  }): Promise<WikiReviewCandidate> {
    await this.ready()
    return await this.requireCandidates().add({
      title: input.title,
      sourceKind: input.sourceKind ?? 'manual',
      sourceRef: input.sourceRef ?? null,
      workspace: input.workspace ?? null,
      summary: input.summary,
      maxPending: this.config.maxPendingCandidates.get(),
      maxChars: this.config.maxCandidateChars.get(),
    })
  }

  /**
   * Dismiss a pending review candidate without launching any agent.
   * @param id - Candidate identifier.
   * @param note - Optional dismissal reason.
   * @returns The updated `rejected` candidate.
   */
  async dismissCandidate(id: string, note?: string | null): Promise<WikiReviewCandidate> {
    await this.ready()
    return await this.requireCandidates().dismiss(id, note ?? null)
  }

  /**
   * Launch an independent Review-Compiler Agent session after explicit user approval.
   * @param request - Target candidate, raw source, lint pass, or wiki query.
   * @returns Created session id (and approved candidate id when applicable).
   */
  async dispatchReview(request: WikiReviewDispatchRequest): Promise<WikiReviewDispatchResult> {
    await this.ready()
    const registry = this.agentRegistry
    if (registry === undefined) {
      throw new WikiError(
        'cannot dispatch review agent: ctx.agents is not available in this profile',
        'PRISM_WIKI_AGENTS_UNAVAILABLE',
      )
    }

    const sessionId = brandString<SessionId>(`wiki-review-${randomUUID()}`)
    let prompt: string
    let cwd = this.vaultRoot()
    let candidateId: string | undefined

    if (request.kind === 'candidate') {
      // Atomically claim the pending candidate before launching the Agent so
      // concurrent approvals cannot spawn duplicate Review-Compiler sessions.
      const claimed = await this.requireCandidates().markDispatched(request.candidateId, sessionId)
      candidateId = claimed.id
      if (claimed.workspace !== null && claimed.workspace !== '') cwd = claimed.workspace
      prompt = buildCandidateReviewPrompt(claimed)
    } else if (request.kind === 'source') {
      const slice = await this.readSource(request.path)
      prompt = buildSourceReviewPrompt(request.path, slice.text, slice.truncated)
    } else if (request.kind === 'lint') {
      const report = await this.lint()
      prompt = buildLintReviewPrompt(report)
    } else {
      const query = request.query.trim()
      if (query === '') throw new WikiError('query must not be empty', 'PRISM_WIKI_INVALID_REQUEST')
      prompt = buildQueryPrompt(query, request.pages ?? [])
    }

    this.reviewSessions.add(sessionId)
    try {
      const { agent } = await registry.create({
        sessionId,
        agentOptions: this.reviewAgentOptions(),
        meta: { cwd },
      })
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'user' },
      }))
    } catch (error: unknown) {
      this.reviewSessions.delete(sessionId)
      if (candidateId !== undefined) await this.requireCandidates().revertDispatch(candidateId, sessionId)
      throw error
    }

    return candidateId === undefined ? { sessionId } : { sessionId, candidateId }
  }

  private reviewAgentOptions(): AgentOptions {
    const defaults = this.defaultModel
    if (defaults === undefined) return {}
    return {
      get provider() { return defaults.currentSelection().provider },
      get model() { return defaults.currentSelection().model },
      get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
    }
  }

  private sessionTracking(agent: Agent): {
    readonly injectedPages: ReadonlySet<string>
    readonly schemaDelivered: boolean
    readonly projected: boolean
    readonly local: LocalSessionState
  } {
    let local = this.localState.get(agent)
    if (local === undefined) {
      local = { injectedPages: new Set<string>(), schemaDelivered: false, compactions: 0 }
      this.localState.set(agent, local)
    }
    const projected = this.projectionHandle?.stateOf(agent.session)
    if (projected !== undefined) {
      if (projected.compactions !== local.compactions) {
        local.injectedPages.clear()
        local.schemaDelivered = false
        local.compactions = projected.compactions
      }
      // When sessionProjections is active, routed page dedupe comes strictly
      // from committed session events so an outer rejection or abort never
      // suppresses un-committed pages on the next attempt.
      return {
        injectedPages: new Set<string>(projected.injectedPages),
        schemaDelivered: projected.schemaDelivered || local.schemaDelivered,
        projected: true,
        local,
      }
    }
    return { injectedPages: local.injectedPages, schemaDelivered: local.schemaDelivered, projected: false, local }
  }

  private async buildPreStepFrame(
    agent: Agent,
    messages: readonly UserMessage[],
  ): Promise<{ readonly text: string; readonly sections: readonly ContextSnapshotSection[] } | null> {
    const tracking = this.sessionTracking(agent)
    const sections: ContextSnapshotSection[] = []
    let routedText = ''
    let routedPaths: readonly string[] = []

    if (this.config.autoRouteEnabled.get()) {
      const query = latestHumanPromptText(messages)
      if (query !== '') {
        const routed = await this.routeForTurn(query, agent.session.header.cwd, tracking.injectedPages)
        if (routed !== null && routed.previewText !== '') {
          routedText = routed.previewText
          routedPaths = extractInjectedWikiPaths(routed.previewText)
          if (this.config.schemaDeliveryEnabled.get() && !tracking.schemaDelivered) {
            this.schemaPending.add(agent)
          }
        }
      }
    }

    const schemaText = await this.takeSchemaFrame(agent, tracking)
    if (schemaText !== '') sections.push({ name: 'prism-wiki-schema', text: schemaText })
    if (routedText !== '') {
      sections.push({ name: 'prism-wiki-context', text: routedText })
      if (!tracking.projected) {
        for (const path of routedPaths) tracking.local.injectedPages.add(path)
      }
    }
    if (sections.length === 0) return null
    return { text: sections.map(section => section.text).join('\n\n'), sections }
  }

  private async routeForTurn(
    query: string,
    workspace: string | undefined,
    excludePaths: ReadonlySet<string>,
  ): Promise<WikiRouteResult | null> {
    let root: string
    try {
      root = this.vaultRoot()
    } catch (error: unknown) {
      /* v8 ignore next -- vaultRoot() only throws WikiError. */
      if (error instanceof WikiError) return null
      /* v8 ignore next */
      throw error
    }
    const probe = this.files ?? new VaultFiles(root)
    if (!(await probe.hasVault())) return null
    try {
      const files = await this.ready()
      const pageEntries = await files.listPageEntries()
      if (pageEntries.length === 0) return null
      let rules: readonly WikiRouteRule[] = []
      try {
        rules = (await files.readRoutes()).rules
      } catch (error: unknown) {
        if (!(error instanceof WikiVaultError)) throw error
      }
      const maxPages = this.config.autoRouteMaxPages.get()
      const maxChars = this.config.autoRouteMaxChars.get()
      const index = this.requireIndex()
      await index.reconcile(toSearchEntries(pageEntries))
      const ftsHits = await index.search(query, { limit: Math.max(maxPages, this.config.maxSearchResults.get()) })
      return routePages(
        pageEntries.map(entry => entry.page),
        rules,
        {
          query,
          ...(workspace === undefined ? {} : { workspace }),
          excludePaths,
          maxPages,
          maxChars,
        },
        ftsHits,
      )
    } catch (error: unknown) {
      if (error instanceof WikiVaultError || error instanceof WikiError) return null
      throw error
    }
  }

  /**
   * Read the vault schema for one session and clear the debt.
   *
   * A vault that cannot answer this call — no `AGENTS.md`, no configured root —
   * already answered the tool call that created the debt, so the frame is
   * skipped rather than failing the step it was going to join.
   * @param agent - the session whose step is starting.
   * @param tracking - resolved session tracking state.
   * @returns The frame text, or an empty string when nothing is owed.
   */
  private async takeSchemaFrame(
    agent: Agent,
    tracking: { readonly schemaDelivered: boolean; readonly local: LocalSessionState },
  ): Promise<string> {
    if (!this.schemaPending.has(agent) || tracking.schemaDelivered) return ''
    this.schemaPending.delete(agent)
    tracking.local.schemaDelivered = true
    let schema: string
    try {
      schema = await (await this.ready()).readSchema()
    } catch (error: unknown) {
      if (error instanceof WikiVaultError || error instanceof WikiError) return ''
      throw error
    }
    return `${SCHEMA_MARKER}\n${schema.trim()}\n</prism-wiki-schema>\nThese are this vault's conventions. Follow them for every page you write.`
  }

  private async captureTurnCandidate(agent: Agent): Promise<void> {
    const wroteWiki = this.turnWroteWiki.has(agent)
    this.turnWroteWiki.delete(agent)
    if (!this.config.captureCandidatesOnTurnEnd.get()) return
    if (wroteWiki || this.reviewSessions.has(agent.session.id) || agent.session.id.startsWith('wiki-review-')) return
    // A Prism-core curator session only reports on the vault; its digest is
    // never a page candidate.
    if (isCuratorSession(this.ctx, agent.session.id)) return

    const turn = extractLatestTurnSummary(agent.session.deriveMessages())
    if (turn === null) return
    if (turn.summary.length < this.config.candidateMinChars.get()) return

    try {
      const root = this.vaultRoot()
      const probe = this.files ?? new VaultFiles(root)
      if (!(await probe.hasVault())) return
      await this.ready()
      await this.requireCandidates().add({
        title: turn.title,
        sourceKind: 'turn',
        sourceRef: agent.session.id,
        workspace: agent.session.header.cwd ?? null,
        summary: turn.summary,
        maxPending: this.config.maxPendingCandidates.get(),
        maxChars: this.config.maxCandidateChars.get(),
      })
    } catch (error: unknown) {
      if (error instanceof WikiError || error instanceof WikiVaultError || error instanceof WikiCandidateError) return
      throw error
    }
  }

  private requireIndex(): WikiSearchIndex {
    /* v8 ignore next -- ready() opens the cache before callers reach this guard. */
    if (this.index === undefined) throw new WikiError('the search cache is not open', 'PRISM_WIKI_NOT_READY')
    return this.index
  }

  private requireCandidates(): WikiCandidateStore {
    /* v8 ignore next -- ready() opens the candidate store before callers reach this guard. */
    if (this.candidateStore === undefined) throw new WikiError('the candidate store is not open', 'PRISM_WIKI_NOT_READY')
    return this.candidateStore
  }
}

/** Convert parsed vault entries to search-index rows. */
function toSearchEntries(entries: readonly { readonly page: WikiPage; readonly mtimeMs: number }[]): readonly WikiSearchEntry[] {
  return entries.map(({ page, mtimeMs }) => ({
    path: page.path,
    title: page.frontmatter.title,
    body: page.body,
    type: page.frontmatter.type,
    status: page.frontmatter.status,
    updated: page.frontmatter.updated,
    tags: page.frontmatter.tags,
    mtimeMs,
  }))
}

/** Extract concatenated text blocks from one message. */
function messageText(message: Message): string {
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** Extract the latest human user prompt text from candidate step messages. */
function latestHumanPromptText(messages: readonly UserMessage[]): string {
  for (const message of [...messages].reverse()) {
    if (message.source.kind !== 'user') continue
    const text = messageText(message)
    if (text !== '') return text
  }
  return ''
}

/** Extract a concise title + combined Q&A text for the most recent turn in derived messages. */
function extractLatestTurnSummary(messages: readonly Message[]): { readonly title: string; readonly summary: string } | null {
  let lastUserIndex = -1
  let lastUserMessage: Message | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user' && message.source.kind === 'user') {
      lastUserIndex = index
      lastUserMessage = message
    }
  }
  if (lastUserMessage === undefined) return null
  const userText = messageText(lastUserMessage)
  const assistantParts: string[] = []
  for (const message of messages.slice(lastUserIndex + 1)) {
    if (message.role === 'assistant') {
      const text = messageText(message)
      if (text !== '') assistantParts.push(text)
    }
  }
  if (userText === '' || assistantParts.length === 0) return null
  /* v8 ignore next -- split always yields at least one segment. */
  const firstLine = (userText.split(/\r?\n/u)[0] ?? userText).trim()
  const title = firstLine.length <= 72 ? firstLine : `${firstLine.slice(0, 71)}…`
  const summary = `User prompt:\n${userText}\n\nAssistant conclusion:\n${assistantParts.join('\n\n')}`
  return { title, summary }
}

/** Build the structured Review-then-Compile prompt for an approved candidate. */
function buildCandidateReviewPrompt(candidate: WikiReviewCandidate): string {
  return [
    'You are an independent Wiki Reviewer-Compiler agent explicitly approved by the operator.',
    `Candidate ID: ${candidate.id}`,
    `Title: ${candidate.title}`,
    `Origin: ${candidate.sourceKind}${candidate.sourceRef === null ? '' : ` (${candidate.sourceRef})`}`,
    '',
    'Step 1 (Inspect): Read the vault conventions (`AGENTS.md` is delivered when you call a wiki tool) and search/read related existing pages with `wiki_search` and `wiki_read`.',
    'Step 2 (Review Gate): Judge whether the material below contains durable, reusable knowledge worth compiling into the wiki. Reject ephemeral debugging chatter, duplicates of already-current pages, or unverified speculation.',
    'Step 3 (Act):',
    '- If REJECTED: state a clear rejection reason and make NO `wiki_write` or `wiki_source add` calls.',
    `- If APPROVED: archive the material under \`raw/inbox/${candidate.id}.md\` with \`wiki_source\` (action: add), compile or revise every affected page under \`wiki/\` using \`wiki_write\` (maintaining frontmatter, \`sources\`, \`[[wikilinks]]\`, and \`contradicts\`), and confirm integration with \`wiki_source\` (action: integrate).`,
    '',
    '--- Candidate Material ---',
    candidate.summary,
  ].join('\n')
}

/** Build the structured Review-then-Compile prompt for an unintegrated raw source. */
function buildSourceReviewPrompt(path: WikiSourcePath, text: string, truncated: boolean): string {
  return [
    'You are an independent Wiki Reviewer-Compiler agent explicitly approved by the operator.',
    `Raw source: raw/${path}${truncated ? ' (preview truncated; call wiki_source read for more)' : ''}`,
    '',
    'Step 1 (Inspect): Search and read related pages in the vault with `wiki_search` and `wiki_read` and follow `AGENTS.md`.',
    'Step 2 (Review Gate): Evaluate whether this raw source adds durable knowledge or updates/contradicts existing pages.',
    'Step 3 (Act): If not worth compiling, explain why without writing. If approved, compile/update every affected page with `wiki_write` citing this source in `sources`, then confirm via `wiki_source` (action: integrate).',
    '',
    '--- Raw Source Preview ---',
    text,
  ].join('\n')
}

/** Build the structured Lint-Fix prompt for the vault health pass. */
function buildLintReviewPrompt(report: WikiLintReport): string {
  const lines = report.findings.slice(0, 30).map(
    finding => `- [${finding.kind}] ${finding.page ?? 'vault'}: ${finding.detail}`,
  )
  return [
    'You are a Wiki Maintenance agent dispatched by the operator to review vault health findings.',
    `Current report: ${String(report.pages)} page(s), ${String(report.sources)} source(s), ${String(report.findings.length)} finding(s).`,
    ...(lines.length > 0 ? ['', ...lines] : []),
    '',
    'Run `wiki_lint`, inspect affected pages with `wiki_read`, and resolve safe defects according to `AGENTS.md`. Report anything that needs human judgment.',
  ].join('\n')
}

/** Build the operator-triggered wiki Q&A / synthesis prompt. */
function buildQueryPrompt(query: string, pages: readonly WikiPagePath[]): string {
  const scope = pages.length > 0 ? `Start from these pages: ${pages.join(', ')}.` : 'Use `wiki_search` and `wiki_read` to gather relevant pages.'
  return [
    'Answer the following question from the knowledge vault.',
    scope,
    'Cite the pages you draw on, highlight any disputed or contradictory claims, and file a synthesis page with `wiki_write` only if the answer synthesizes multiple pages into durable knowledge.',
    '',
    `Question: ${query}`,
  ].join('\n')
}

/**
 * Resolve every `[[wikilink]]` in a body against a known page set, matching a
 * page's path, its filename stem, or one of its declared aliases.
 * @param body - Markdown body to scan.
 * @param pages - Pages the links may resolve to.
 * @returns Resolved page identities, de-duplicated, unresolvable links dropped.
 */
export function resolveLinks(body: string, pages: readonly WikiPage[]): readonly WikiPagePath[] {
  const byName = new Map<string, WikiPagePath>()
  for (const page of pages) {
    const stem = page.path.slice(page.path.lastIndexOf('/') + 1).replace(/\.md$/u, '')
    byName.set(stem.toLowerCase(), page.path)
    byName.set(page.path.replace(/\.md$/u, '').toLowerCase(), page.path)
    for (const alias of page.frontmatter.aliases) byName.set(alias.toLowerCase(), page.path)
  }
  const resolved = new Set<WikiPagePath>()
  for (const name of extractWikiLinks(body)) {
    const target = byName.get(name.trim().toLowerCase())
    if (target !== undefined) resolved.add(target)
  }
  return [...resolved]
}

/**
 * Enforce a character bound on caller-supplied text.
 * @param text - Text to bound.
 * @param max - Maximum accepted length in Unicode code units.
 * @param label - Name of the bounded value, used in the failure message.
 * @returns The text unchanged when it fits.
 */
export function enforceChars(text: string, max: number, label: string): string {
  if (text.length > max) {
    throw new WikiError(`${label} exceeds ${max} characters`, 'PRISM_WIKI_TOO_LARGE')
  }
  return text
}

export { WikiVaultError, VaultFiles, WikiCandidateError, WikiCandidateStore }
export type {
  WikiLintReport,
  WikiPage,
  WikiPageDraft,
  WikiPagePath,
  WikiPageView,
  WikiRenameResult,
  WikiReviewCandidate,
  WikiReviewDispatchRequest,
  WikiReviewDispatchResult,
  WikiRouteRequest,
  WikiRouteResult,
  WikiRouteRule,
  WikiRoutesDocument,
  WikiSchemaDocument,
  WikiSearchFilter,
  WikiSearchHit,
  WikiSourcePath,
  WikiSourceView,
  WikiVaultStatus,
}

/**
 * Brand a model-supplied page path, which reaches the tools as a bare string.
 * @param value - Vault-relative page path as the caller wrote it.
 * @returns The same path carrying its page identity.
 */
export const brandPagePath = (value: string): WikiPagePath => brandString<WikiPagePath>(value)

/**
 * Brand a model-supplied raw-source path, which reaches the tools as a bare string.
 * @param value - Source path relative to `raw/` as the caller wrote it.
 * @returns The same path carrying its source identity.
 */
export const brandSourcePath = (value: string): WikiSourcePath => brandString<WikiSourcePath>(value)

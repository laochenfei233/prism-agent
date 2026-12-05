/**
 * Shared vocabulary of the wiki vault: page identity, the frontmatter every
 * page carries, what a search returns, and what the lint report is made of.
 * @module @prism/prism-wiki/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identity of one wiki page: a posix path relative to the vault's `wiki/` directory, including its `.md` suffix. */
export type WikiPagePath = Branded<'WikiPagePath'>

/** Identity of one raw source: a posix path relative to the vault's `raw/` directory. */
export type WikiSourcePath = Branded<'WikiSourcePath'>

/** A page's kind, which also selects the directory the page is filed in. */
export type WikiPageType = 'overview' | 'entity' | 'concept' | 'source' | 'comparison' | 'synthesis'

/** Whether a page's claims still stand. */
export type WikiPageStatus = 'current' | 'stub' | 'superseded' | 'disputed'

/** The frontmatter the vault guarantees on every page it writes. */
export interface WikiFrontmatter {
  /** Human-facing page title. */
  readonly title: string
  /** Page kind, which fixes the page's directory. */
  readonly type: WikiPageType
  /** Lowercase recall tags. */
  readonly tags: readonly string[]
  /** ISO calendar date of the last write, `YYYY-MM-DD`. */
  readonly updated: string
  /** Whether the page's claims still stand. */
  readonly status: WikiPageStatus
  /** Raw source paths this page cites, relative to `raw/`. */
  readonly sources: readonly string[]
  /** Alternative names Obsidian resolves to this page. */
  readonly aliases: readonly string[]
  /** Author's stated certainty, or null when unstated. */
  readonly confidence: number | null
  /** Page names this page disagrees with, relative to `wiki/`. */
  readonly contradicts: readonly string[]
}

/** One page as stored. */
export interface WikiPage {
  /** Vault-relative page identity. */
  readonly path: WikiPagePath
  /** Parsed and validated frontmatter. */
  readonly frontmatter: WikiFrontmatter
  /** Markdown body with the frontmatter block removed. */
  readonly body: string
  /** SHA-256 of the complete file text; the value `expectedRevision` compares against. */
  readonly revision: string
}

/** What a write accepts for one page. */
export interface WikiPageDraft {
  /** Vault-relative page identity. */
  readonly path: WikiPagePath
  /** Frontmatter to store. */
  readonly frontmatter: WikiFrontmatter
  /** Markdown body to store. */
  readonly body: string
  /** When present, the write is refused unless the stored page hashes to this value. */
  readonly expectedRevision?: string
}

/** One ranked search result. */
export interface WikiSearchHit {
  /** Vault-relative page identity. */
  readonly path: WikiPagePath
  /** Page title. */
  readonly title: string
  /** Page kind. */
  readonly type: WikiPageType
  /** Whether the page's claims still stand. */
  readonly status: WikiPageStatus
  /** ISO calendar date of the last write. */
  readonly updated: string
  /** Text around the first match. */
  readonly excerpt: string
}

/** The narrowing `wiki_search` and the Web page apply on top of a literal query. */
export interface WikiSearchFilter {
  /** Keep only pages of this kind. */
  readonly type?: WikiPageType
  /** Keep only pages carrying every one of these tags. */
  readonly tags?: readonly string[]
  /** Keep only pages in this state. */
  readonly status?: WikiPageStatus
  /** Maximum hits to return. */
  readonly limit: number
}

/** A page together with the relations `wiki_read` reports beside it. */
export interface WikiPageView {
  /** The page itself. */
  readonly page: WikiPage
  /** Pages this page links to, as written. */
  readonly links: readonly WikiPagePath[]
  /** Pages that link to this page. */
  readonly backlinks: readonly WikiPagePath[]
  /** Raw sources this page cites. */
  readonly sources: readonly string[]
}

/** One raw source and how far it has been integrated. */
export interface WikiSourceView {
  /** Source identity, relative to `raw/`. */
  readonly path: WikiSourcePath
  /** Whether a page cites this source. */
  readonly integrated: boolean
  /** Pages citing this source. */
  readonly pages: readonly WikiPagePath[]
}

/** The classes of defect `wiki_lint` reports. */
export type WikiLintKind =
  | 'orphan-page'
  | 'broken-link'
  | 'missing-page'
  | 'unintegrated-source'
  | 'missing-source'
  | 'frontmatter'
  | 'contradiction'
  | 'stale-page'

/** One lint finding, addressed to the page a reader opens to act on it. */
export interface WikiLintFinding {
  /** Which class of defect this is. */
  readonly kind: WikiLintKind
  /** The page to open, or null when the finding is about the vault as a whole. */
  readonly page: WikiPagePath | null
  /** One line naming the defect. */
  readonly detail: string
}

/** The complete health report for one vault. */
export interface WikiLintReport {
  /** Pages examined. */
  readonly pages: number
  /** Raw sources examined. */
  readonly sources: number
  /** Everything the pass found, ordered by kind and then by page. */
  readonly findings: readonly WikiLintFinding[]
}

/** Vault statistics for `/wiki status`. */
export interface WikiVaultStatus {
  /** Absolute vault directory. */
  readonly vaultRoot: string
  /** Pages present. */
  readonly pages: number
  /** Raw sources present. */
  readonly sources: number
  /** Raw sources no page cites. */
  readonly pendingSources: number
  /** The newest log entry heading, or null when the log is empty. */
  readonly lastLogEntry: string | null
}

/** How deeply a routed page is packed into the agent context frame. */
export type WikiRouteMode = 'full' | 'summary'

/** One declarative rule stored in `<vaultRoot>/routes.yml`. */
export interface WikiRouteRule {
  /** Stable rule identifier, unique within `routes.yml`. */
  readonly id: string
  /** Short human-facing description of what this route covers. */
  readonly description: string
  /** Whether this rule participates in routing. */
  readonly enabled: boolean
  /** Case-insensitive posix path substrings or `*` wildcards matched against the session workspace. */
  readonly workspace: readonly string[]
  /** Case-insensitive substrings matched against the incoming query. */
  readonly keywords: readonly string[]
  /** Lowercase recall tags matched against query tokens or target pages. */
  readonly tags: readonly string[]
  /** Vault-relative page paths or directory prefixes (e.g. `concepts/`) promoted by this rule. */
  readonly pages: readonly string[]
  /** Whether matched pages receive full body or compact summary cards. */
  readonly mode: WikiRouteMode
  /** Additive tie-breaker weight applied on top of the base rule score. */
  readonly priority: number
}

/** Parsed `<vaultRoot>/routes.yml` contents and optimistic concurrency revision. */
export interface WikiRoutesDocument {
  /** Rules in file order. */
  readonly rules: readonly WikiRouteRule[]
  /** SHA-256 of the file text, or null when `routes.yml` does not exist yet. */
  readonly revision: string | null
}

/** Signal family that brought a page into a route decision. */
export type WikiRouteReasonKind = 'rule' | 'title' | 'alias' | 'tag' | 'slug' | 'body' | 'fts' | 'link'

/** One explainable signal explaining why a page was routed. */
export interface WikiRouteReason {
  /** Signal class. */
  readonly kind: WikiRouteReasonKind
  /** Human-readable explanation of the match. */
  readonly detail: string
  /** Rule identifier when `kind` is `rule`. */
  readonly ruleId?: string
  /** Source page when `kind` is `link`. */
  readonly from?: WikiPagePath
}

/** One page selected by the Knowledge Router. */
export interface WikiRouteHit {
  /** Vault-relative page identity. */
  readonly path: WikiPagePath
  /** Page title. */
  readonly title: string
  /** Page kind. */
  readonly type: WikiPageType
  /** Whether the page's claims still stand. */
  readonly status: WikiPageStatus
  /** ISO calendar date of the last write. */
  readonly updated: string
  /** Recall tags. */
  readonly tags: readonly string[]
  /** Deterministic composite score used for ranking. */
  readonly score: number
  /** Progressive-disclosure packing mode for this hit. */
  readonly mode: WikiRouteMode
  /** Short lead paragraph or search excerpt. */
  readonly excerpt: string
  /** Ordered signals that produced this hit. */
  readonly reasons: readonly WikiRouteReason[]
  /** True when the page is `disputed` or lists `contradicts`. */
  readonly disputed: boolean
  /** Page names this page disagrees with. */
  readonly contradicts: readonly string[]
}

/** Input to one Knowledge Router evaluation. */
export interface WikiRouteRequest {
  /** Incoming user prompt or test query. */
  readonly query: string
  /** Optional session working directory or test workspace path. */
  readonly workspace?: string
  /** Page paths already delivered in this session and skipped by this pass. */
  readonly excludePaths?: ReadonlySet<string>
  /** Caller-requested page cap; deployment `autoRouteMaxPages` still bounds it. */
  readonly maxPages?: number
  /** Caller-requested character budget; deployment `autoRouteMaxChars` still bounds it. */
  readonly maxChars?: number
}

/** Ranked pages and progressive-disclosure preview produced by one routing pass. */
export interface WikiRouteResult {
  /** Ranked routed hits, best first. */
  readonly hits: readonly WikiRouteHit[]
  /** Packed `<prism-wiki-context>` text ready for agent injection or operator preview. */
  readonly previewText: string
  /** Whether the character budget cut any full body or trailing hits short. */
  readonly truncated: boolean
}

/** Outcome of renaming or moving one wiki page. */
export interface WikiRenameResult {
  /** The stored page at its new path. */
  readonly page: WikiPage
  /** Referring pages whose `[[wikilinks]]` or `contradicts` entries were updated. */
  readonly updatedReferrers: readonly WikiPagePath[]
}

/** Vault schema text paired with its SHA-256 optimistic concurrency revision. */
export interface WikiSchemaDocument {
  /** Current contents of `<vaultRoot>/AGENTS.md`. */
  readonly text: string
  /** SHA-256 hex digest of `text`. */
  readonly revision: string
}

/**
 * Where a pending review candidate originated: a substantive turn, an ingested
 * raw source, a standalone manual note, a `wiki_flag` knowledge-gap flag, or a
 * memory-pass promotion.
 */
export type WikiCandidateSourceKind = 'turn' | 'raw-source' | 'manual' | 'flag' | 'memory'

/** Lifecycle state of one review candidate awaiting or past user approval. */
export type WikiCandidateStatus = 'pending' | 'dispatched' | 'rejected'

/** One material queued for explicit user approval before dispatching a review agent. */
export interface WikiReviewCandidate {
  /** Stable candidate identifier. */
  readonly id: string
  /** Short display title. */
  readonly title: string
  /** Origin category of this candidate. */
  readonly sourceKind: WikiCandidateSourceKind
  /** Originating session id or raw source path, or null for standalone manual notes. */
  readonly sourceRef: string | null
  /** Associated workspace path, or null when unassociated. */
  readonly workspace: string | null
  /** Bounded candidate text for the operator and the reviewer agent. */
  readonly summary: string
  /** ISO-8601 creation timestamp. */
  readonly createdAt: string
  /** Approval lifecycle state. */
  readonly status: WikiCandidateStatus
  /** Session id of the dispatched Review-Compiler agent, when approved and launched. */
  readonly reviewSessionId: string | null
  /** Optional operator note (such as a dismissal reason). */
  readonly note: string | null
}

/** Explicit operator request to launch an independent Review-Compiler Agent session. */
export type WikiReviewDispatchRequest =
  | { readonly kind: 'candidate'; readonly candidateId: string }
  | { readonly kind: 'source'; readonly path: WikiSourcePath }
  | { readonly kind: 'lint' }
  | { readonly kind: 'query'; readonly query: string; readonly pages?: readonly WikiPagePath[] }

/** Receipt returned after launching a Review-Compiler Agent session. */
export interface WikiReviewDispatchResult {
  /** Created agent session id. */
  readonly sessionId: string
  /** Approved candidate id when `kind` was `candidate`. */
  readonly candidateId?: string
}

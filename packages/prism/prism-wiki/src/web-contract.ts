/**
 * Wire vocabulary shared by the wiki Host routes and the browser half. These
 * types describe JSON that crosses the Connection fetch registry, so every
 * field is plain JSON: no functions, no class instances, no branded values
 * leaking into the browser bundle.
 * @module @prism/prism-wiki/web-contract
 */

import type {
  WikiCandidateSourceKind, WikiCandidateStatus, WikiFrontmatter, WikiLintReport,
  WikiPageStatus, WikiPageType, WikiRouteMode, WikiRouteReasonKind, WikiSearchHit,
} from './types.ts'

/** One failed wiki request, named by a stable code. */
export interface WikiFailure {
  /** Machine-readable discriminant the page branches on. */
  readonly code: string
  /** One plain-language sentence shown to the reader. */
  readonly message: string
  /** The stored page, present when a revision conflict refused a save so the editor can show it. */
  readonly current?: WikiPagePayload
}

/** The envelope every wiki route answers with. */
export type WikiResponse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WikiFailure }

/** One row of the vault tree. */
export interface WikiPageSummary {
  /** Vault-relative page path, including its `.md` suffix. */
  readonly path: string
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
}

/** One page as the page renders it. */
export interface WikiPagePayload {
  /** Vault-relative page path. */
  readonly path: string
  /** Parsed frontmatter. */
  readonly frontmatter: WikiFrontmatter
  /** Markdown body. */
  readonly body: string
  /** SHA-256 of the complete file text; the value a save must echo back. */
  readonly revision: string
}

/** The body of a read request. */
export interface WikiReadRequest {
  /** Vault-relative page path. */
  readonly path: string
}

/** The answer to a read request. */
export interface WikiReadValue {
  /** The requested page. */
  readonly page: WikiPagePayload
  /** Paths this page links to. */
  readonly links: readonly string[]
  /** Paths linking to this page. */
  readonly backlinks: readonly string[]
  /** Raw sources this page cites. */
  readonly sources: readonly string[]
}

/** The answer to a list request. */
export interface WikiListValue {
  /** Every page in the vault. */
  readonly pages: readonly WikiPageSummary[]
}

/** The body of a search request. */
export interface WikiSearchRequest {
  /** Literal query text; an empty string lists pages newest first. */
  readonly query: string
  /** Keep only pages of this kind. */
  readonly type?: WikiPageType
  /** Keep only pages carrying every one of these tags. */
  readonly tags?: readonly string[]
  /** Keep only pages in this state. */
  readonly status?: WikiPageStatus
  /** Requested hit count; the deployment cap still applies. */
  readonly limit?: number
}

/** The answer to a search request. */
export interface WikiSearchValue {
  /** Ranked hits. */
  readonly hits: readonly WikiSearchHit[]
}

/** The body of a save request. */
export interface WikiSaveRequest {
  /** Vault-relative page path. */
  readonly path: string
  /** Frontmatter to store. */
  readonly frontmatter: WikiFrontmatter
  /** Markdown body to store. */
  readonly body: string
  /** Revision the editor loaded; a mismatch is refused instead of overwriting. */
  readonly expectedRevision?: string
}

/** The answer to a save request. */
export interface WikiSaveValue {
  /** The stored page, carrying its new revision. */
  readonly page: WikiPagePayload
}

/** The body of a raw-source read request. */
export interface WikiSourceRequest {
  /** Source identity relative to `raw/`. */
  readonly path: string
  /** Requested character bound; the deployment cap still applies. */
  readonly maxChars?: number
}

/** The answer to a raw-source read request. */
export interface WikiSourceValue {
  /** Source identity relative to `raw/`. */
  readonly path: string
  /** The source text, bounded by the character cap. */
  readonly text: string
  /** Whether the bound cut the text short. */
  readonly truncated: boolean
}

/** The answer to a lint request. */
export interface WikiLintValue {
  /** The vault health report. */
  readonly report: WikiLintReport
}

/** One declarative routing rule on the wire. */
export interface WikiRouteRulePayload {
  /** Stable rule identifier. */
  readonly id: string
  /** Human-facing description. */
  readonly description: string
  /** Whether this rule is active. */
  readonly enabled: boolean
  /** Workspace path patterns. */
  readonly workspace: readonly string[]
  /** Query keyword substrings. */
  readonly keywords: readonly string[]
  /** Lowercase recall tags. */
  readonly tags: readonly string[]
  /** Target page paths or directory prefixes. */
  readonly pages: readonly string[]
  /** Packing mode for matched pages. */
  readonly mode: WikiRouteMode
  /** Additive priority weight. */
  readonly priority: number
}

/** One explainable routing reason on the wire. */
export interface WikiRouteReasonPayload {
  /** Signal family. */
  readonly kind: WikiRouteReasonKind
  /** Human-readable match detail. */
  readonly detail: string
  /** Rule id when `kind` is `rule`. */
  readonly ruleId?: string
  /** Source page path when `kind` is `link`. */
  readonly from?: string
}

/** One ranked routed hit on the wire. */
export interface WikiRouteHitPayload {
  /** Vault-relative page path. */
  readonly path: string
  /** Page title. */
  readonly title: string
  /** Page kind. */
  readonly type: WikiPageType
  /** Page status. */
  readonly status: WikiPageStatus
  /** ISO date of the last write. */
  readonly updated: string
  /** Recall tags. */
  readonly tags: readonly string[]
  /** Composite deterministic score. */
  readonly score: number
  /** Progressive-disclosure packing mode. */
  readonly mode: WikiRouteMode
  /** Short excerpt. */
  readonly excerpt: string
  /** Ordered signals that matched this page. */
  readonly reasons: readonly WikiRouteReasonPayload[]
  /** Whether the page is disputed or carries `contradicts`. */
  readonly disputed: boolean
  /** Contradicted page names. */
  readonly contradicts: readonly string[]
}

/** Body of a knowledge-routing test or lookup request. */
export interface WikiRouteApiRequest {
  /** Query text to route. */
  readonly query: string
  /** Optional workspace directory path. */
  readonly workspace?: string
  /** Optional page cap. */
  readonly maxPages?: number
  /** Optional character budget. */
  readonly maxChars?: number
}

/** Answer to a knowledge-routing request. */
export interface WikiRouteApiValue {
  /** Ranked routed hits. */
  readonly hits: readonly WikiRouteHitPayload[]
  /** Packed `<prism-wiki-context>` preview text. */
  readonly previewText: string
  /** Whether the character budget truncated output. */
  readonly truncated: boolean
}

/** Answer to reading or saving `routes.yml`. */
export interface WikiRoutesValue {
  /** Validated rules in file order. */
  readonly rules: readonly WikiRouteRulePayload[]
  /** SHA-256 revision, or null when `routes.yml` does not exist yet. */
  readonly revision: string | null
}

/** Body of a `routes.yml` save request. */
export interface WikiRoutesSaveRequest {
  /** Complete rule list to persist. */
  readonly rules: readonly WikiRouteRulePayload[]
  /** Expected revision (`null` asserts file absence). */
  readonly expectedRevision?: string | null
}

/** One raw source summary on the wire. */
export interface WikiSourceSummaryPayload {
  /** Source path relative to `raw/`. */
  readonly path: string
  /** Whether at least one wiki page cites this source. */
  readonly integrated: boolean
  /** Wiki page paths citing this source. */
  readonly pages: readonly string[]
}

/** Answer to listing raw sources. */
export interface WikiSourcesValue {
  /** Every raw source, ordered by path. */
  readonly sources: readonly WikiSourceSummaryPayload[]
}

/** Body of adding a new immutable raw source. */
export interface WikiSourceAddRequest {
  /** Target path relative to `raw/`. */
  readonly path: string
  /** Raw source text. */
  readonly text: string
}

/** Answer to adding a new raw source. */
export interface WikiSourceAddValue {
  /** Registered source summary. */
  readonly source: WikiSourceSummaryPayload
}

/** One review candidate on the wire. */
export interface WikiCandidatePayload {
  /** Candidate identifier. */
  readonly id: string
  /** Short display title. */
  readonly title: string
  /** Origin category. */
  readonly sourceKind: WikiCandidateSourceKind
  /** Originating session id or raw path, or null. */
  readonly sourceRef: string | null
  /** Associated workspace path, or null. */
  readonly workspace: string | null
  /** Bounded candidate text. */
  readonly summary: string
  /** ISO-8601 creation timestamp. */
  readonly createdAt: string
  /** Lifecycle status. */
  readonly status: WikiCandidateStatus
  /** Launched review session id, or null. */
  readonly reviewSessionId: string | null
  /** Optional operator note. */
  readonly note: string | null
}

/** Answer to listing review candidates. */
export interface WikiCandidatesValue {
  /** Candidates newest first. */
  readonly candidates: readonly WikiCandidatePayload[]
}

/** Body of manually queuing a note for operator-approved review. */
export interface WikiCandidateAddRequest {
  /** Short display title. */
  readonly title: string
  /** Candidate text to review. */
  readonly summary: string
  /** Optional associated workspace path. */
  readonly workspace?: string
}

/** Answer to queuing or dismissing one candidate. */
export interface WikiCandidateMutationValue {
  /** Stored candidate record. */
  readonly candidate: WikiCandidatePayload
}

/** Body of dismissing a pending review candidate. */
export interface WikiCandidateDismissRequest {
  /** Candidate identifier. */
  readonly id: string
  /** Optional dismissal note. */
  readonly note?: string
}

/** Body of dispatching an operator-approved Review-Compiler Agent session. */
export type WikiReviewDispatchApiRequest =
  | { readonly kind: 'candidate'; readonly candidateId: string }
  | { readonly kind: 'source'; readonly path: string }
  | { readonly kind: 'lint' }
  | { readonly kind: 'query'; readonly query: string; readonly pages?: readonly string[] }

/** Answer to dispatching a Review-Compiler Agent session. */
export interface WikiReviewDispatchApiValue {
  /** Created session id. */
  readonly sessionId: string
  /** Dispatched candidate id when `kind` was `candidate`. */
  readonly candidateId?: string
}

/** Body of deleting one wiki page. */
export interface WikiDeleteRequest {
  /** Vault-relative page path. */
  readonly path: string
  /** Optional expected revision. */
  readonly expectedRevision?: string
}

/** Answer to deleting one wiki page. */
export interface WikiDeleteValue {
  /** Deletion marker. */
  readonly deleted: true
  /** Deleted page path. */
  readonly path: string
}

/** Body of renaming or moving one wiki page. */
export interface WikiRenameRequest {
  /** Existing vault-relative page path. */
  readonly fromPath: string
  /** Destination vault-relative page path. */
  readonly toPath: string
  /** Optional expected revision of `fromPath`. */
  readonly expectedRevision?: string
}

/** Answer to renaming or moving one wiki page. */
export interface WikiRenameValue {
  /** Stored renamed page. */
  readonly page: WikiPagePayload
  /** Referrer pages whose wikilinks or contradicts entries were updated. */
  readonly updatedReferrers: readonly string[]
}

/** Answer to reading or saving `<vaultRoot>/AGENTS.md`. */
export interface WikiSchemaValue {
  /** Current contents of `AGENTS.md`. */
  readonly text: string
  /** SHA-256 revision of `text`. */
  readonly revision: string
}

/** Body of saving `<vaultRoot>/AGENTS.md`. */
export interface WikiSchemaSaveRequest {
  /** Replacement schema markdown. */
  readonly text: string
  /** Optional expected revision. */
  readonly expectedRevision?: string
}

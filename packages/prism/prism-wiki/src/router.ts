/**
 * Deterministic multi-signal Knowledge Router for `@prism/prism-wiki`.
 *
 * Combines declarative `routes.yml` rules, structured frontmatter metadata
 * matching (including terms shorter than SQLite FTS5's trigram floor), FTS5
 * hits, and 1-hop `[[wikilinks]]` expansion into a ranked, budget-bounded
 * progressive-disclosure context frame with explainable match reasons.
 * Zero LLM calls and zero filesystem I/O: callers supply the loaded pages,
 * rules, and optional FTS5 hits.
 *
 * @module @prism/prism-wiki/router
 */

import { extractWikiLinks } from './vault.ts'
import type {
  WikiPage,
  WikiPagePath,
  WikiRouteHit,
  WikiRouteMode,
  WikiRouteReason,
  WikiRouteRequest,
  WikiRouteResult,
  WikiRouteRule,
  WikiSearchFilter,
  WikiSearchHit,
} from './types.ts'

/** Default page cap when the caller specifies none. */
const DEFAULT_MAX_PAGES = 5

/** Default character budget for packed `<prism-wiki-context>` output. */
const DEFAULT_MAX_CHARS = 6000

/** Minimum primary score required to auto-promote the top hit to `full` mode. */
const AUTO_FULL_SCORE_FLOOR = 60

/** Maximum length of one compact excerpt line. */
const EXCERPT_MAX_CHARS = 160

/** Base scores for the four deterministic signal layers. */
const RULE_BASE_SCORE = 100
const TITLE_ALIAS_SCORE = 60
const TAG_SLUG_SCORE = 35
const SHORT_BODY_SCORE = 20
const FTS_TOP_SCORE = 40
const FTS_MIN_SCORE = 15
const FTS_RANK_DECAY = 4
const LINK_HOP_SCORE = 12
const MAX_LINK_SEEDS = 3

/** Opening attribute pattern used by session projections to extract injected paths. */
const CONTEXT_HEADER_PATTERN = /<prism-wiki-context\s+paths="([^"]*)">/g

/** Mutable accumulator for one candidate page during routing. */
interface ScoreAccumulator {
  readonly page: WikiPage
  score: number
  pinned: boolean
  explicitMode: WikiRouteMode | null
  excerpt: string
  readonly reasons: WikiRouteReason[]
}

/**
 * Extract normalized search tokens from user text: ASCII/alphanumeric words
 * (length >= 2) plus CJK runs (length >= 2) and their 2-character bigrams.
 * @param text - raw query or workspace segment.
 * @returns deduplicated lowercase tokens.
 */
export function extractQueryTokens(text: string): readonly string[] {
  const seen = new Set<string>()
  const tokens: string[] = []
  const push = (token: string): void => {
    const clean = token.trim().toLowerCase()
    if (clean.length < 2 || seen.has(clean)) return
    seen.add(clean)
    tokens.push(clean)
  }

  for (const match of text.matchAll(/[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/g)) {
    push(match[0])
  }
  for (const match of text.matchAll(/\p{Script=Han}{2,}/gu)) {
    const run = match[0]
    push(run)
    if (run.length > 2) {
      for (let i = 0; i <= run.length - 2; i += 1) {
        push(run.slice(i, i + 2))
      }
    }
  }
  return tokens
}

/**
 * Whether a normalized posix workspace path matches one `routes.yml` workspace pattern.
 * Patterns without `*` match as case-insensitive substrings; `*` acts as a wildcard.
 * @param workspace - current session working directory.
 * @param pattern - rule workspace pattern.
 * @returns true when the workspace matches the pattern.
 */
export function matchesWorkspacePattern(workspace: string, pattern: string): boolean {
  const normWorkspace = workspace.trim().replace(/\\/g, '/').toLowerCase()
  const normPattern = pattern.trim().replace(/\\/g, '/').toLowerCase()
  if (normWorkspace === '' || normPattern === '') return false
  if (!normPattern.includes('*')) return normWorkspace.includes(normPattern)
  const escaped = normPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(escaped).test(normWorkspace)
}

/**
 * Extract injected page paths from `<prism-wiki-context paths="...">` frames
 * stored in session history so session projections can deduplicate across steps.
 * @param text - concatenated message text blocks.
 * @returns deduplicated vault-relative page paths.
 */
export function extractInjectedWikiPaths(text: string): readonly string[] {
  const paths = new Set<string>()
  for (const match of text.matchAll(CONTEXT_HEADER_PATTERN)) {
    /* v8 ignore next -- the capture group always participates in a match of this pattern. */
    const raw = match[1] ?? ''
    for (const item of raw.split(',')) {
      const trimmed = item.trim()
      if (trimmed !== '') paths.add(trimmed)
    }
  }
  return [...paths]
}

/**
 * Whether a query contains at least one token shorter than SQLite FTS5's
 * 3-character trigram minimum.
 * @param query - raw query string.
 * @returns true when short-token metadata/body fallback should run.
 */
export function hasShortQueryToken(query: string): boolean {
  return extractQueryTokens(query).some(token => token.length < 3)
}

/**
 * Metadata and substring fallback search for queries containing short (<3 char)
 * terms that SQLite FTS5 `trigram` cannot index.
 * @param pages - every parsed page in the vault.
 * @param query - raw query string.
 * @param filter - kind, tag, status, and result-count narrowing.
 * @returns ranked hits ordered by score descending then path ascending.
 */
export function fallbackMetadataSearch(
  pages: readonly WikiPage[],
  query: string,
  filter: WikiSearchFilter,
): readonly WikiSearchHit[] {
  const limit = Math.floor(filter.limit)
  const tokens = extractQueryTokens(query)
  if (tokens.length === 0 || !Number.isFinite(limit) || limit <= 0) return []

  const scored: { readonly page: WikiPage; readonly score: number; readonly matchToken: string }[] = []
  for (const page of pages) {
    if (filter.type !== undefined && page.frontmatter.type !== filter.type) continue
    if (filter.status !== undefined && page.frontmatter.status !== filter.status) continue
    if (filter.tags !== undefined && !filter.tags.every(tag => page.frontmatter.tags.includes(tag))) continue

    let score = 0
    let matchToken = ''
    const titleLower = page.frontmatter.title.toLowerCase()
    const aliasesLower = page.frontmatter.aliases.map(alias => alias.toLowerCase())
    const tagsLower = page.frontmatter.tags.map(tag => tag.toLowerCase())
    const stemLower = pageStem(page.path).toLowerCase()
    const bodyLower = page.body.toLowerCase()

    for (const token of tokens) {
      if (containsToken(titleLower, token) || aliasesLower.some(alias => containsToken(alias, token))) {
        score += TITLE_ALIAS_SCORE
        if (matchToken === '') matchToken = token
      } else if (tagsLower.some(tag => tag === token || containsToken(tag, token)) || containsToken(stemLower, token)) {
        score += TAG_SLUG_SCORE
        if (matchToken === '') matchToken = token
      } else if (containsToken(bodyLower, token)) {
        score += SHORT_BODY_SCORE
        if (matchToken === '') matchToken = token
      }
    }
    if (score > 0) scored.push({ page, score, matchToken })
  }

  scored.sort((left, right) => right.score - left.score || compareStrings(left.page.path, right.page.path))
  return scored.slice(0, limit).map(({ page, matchToken }) => ({
    path: page.path,
    title: page.frontmatter.title,
    type: page.frontmatter.type,
    status: page.frontmatter.status,
    updated: page.frontmatter.updated,
    excerpt: buildExcerpt(page.body, matchToken),
  }))
}

/**
 * Evaluate the four deterministic routing signals over the vault and pack the
 * resulting hits into a progressive-disclosure `<prism-wiki-context>` frame.
 * @param pages - every parsed page in the vault.
 * @param rules - declarative rules from `routes.yml`.
 * @param request - incoming query, workspace, exclusions, and budgets.
 * @param ftsHits - optional precomputed FTS5 hits for `request.query`.
 * @returns ranked hits plus the budget-bounded context preview.
 */
export function routePages(
  pages: readonly WikiPage[],
  rules: readonly WikiRouteRule[],
  request: WikiRouteRequest,
  ftsHits: readonly WikiSearchHit[] = [],
): WikiRouteResult {
  const maxPages = Math.max(0, Math.floor(request.maxPages ?? DEFAULT_MAX_PAGES))
  const maxChars = Math.max(0, Math.floor(request.maxChars ?? DEFAULT_MAX_CHARS))
  if (pages.length === 0 || maxPages === 0 || maxChars === 0) {
    return { hits: [], previewText: '', truncated: false }
  }

  const pageByPath = new Map<string, WikiPage>(pages.map(page => [page.path, page]))
  const scores = new Map<string, ScoreAccumulator>()
  const ensure = (page: WikiPage): ScoreAccumulator => {
    const existing = scores.get(page.path)
    if (existing !== undefined) return existing
    const created: ScoreAccumulator = {
      page,
      score: 0,
      pinned: false,
      explicitMode: null,
      excerpt: leadExcerpt(page.body),
      reasons: [],
    }
    scores.set(page.path, created)
    return created
  }

  const queryLower = request.query.toLowerCase()
  const tokens = extractQueryTokens(request.query)
  const workspaceTokens = request.workspace === undefined ? [] : extractQueryTokens(workspaceBasename(request.workspace))
  const metadataTokens = [...new Set([...tokens, ...workspaceTokens])]

  // Signal 1: Declarative rules from routes.yml
  for (const rule of rules) {
    if (!rule.enabled) continue
    if (!ruleMatchesRequest(rule, request.workspace, queryLower, tokens)) continue
    const targets = resolveRuleTargets(rule, pages)
    for (const target of targets) {
      const entry = ensure(target)
      entry.score += RULE_BASE_SCORE + rule.priority
      entry.pinned = true
      if (entry.explicitMode !== 'full') entry.explicitMode = rule.mode
      entry.reasons.push({
        kind: 'rule',
        ruleId: rule.id,
        detail: rule.description !== '' ? `${rule.id}: ${rule.description}` : rule.id,
      })
    }
  }

  // Signal 2: Structured metadata exact/token match (covers <3 char short terms)
  if (metadataTokens.length > 0) {
    for (const page of pages) {
      if (page.frontmatter.status === 'superseded') continue
      const titleLower = page.frontmatter.title.toLowerCase()
      const aliasesLower = page.frontmatter.aliases.map(alias => alias.toLowerCase())
      const tagsLower = page.frontmatter.tags.map(tag => tag.toLowerCase())
      const stemLower = pageStem(page.path).toLowerCase()
      const bodyLower = page.body.toLowerCase()

      for (const token of metadataTokens) {
        if (containsToken(titleLower, token)) {
          const entry = ensure(page)
          entry.score += TITLE_ALIAS_SCORE
          entry.reasons.push({ kind: 'title', detail: `title matches "${token}"` })
        } else if (aliasesLower.some(alias => containsToken(alias, token))) {
          const entry = ensure(page)
          entry.score += TITLE_ALIAS_SCORE
          entry.reasons.push({ kind: 'alias', detail: `alias matches "${token}"` })
        } else if (tagsLower.some(tag => tag === token || containsToken(tag, token))) {
          const entry = ensure(page)
          entry.score += TAG_SLUG_SCORE
          entry.reasons.push({ kind: 'tag', detail: `tag matches "${token}"` })
        } else if (containsToken(stemLower, token)) {
          const entry = ensure(page)
          entry.score += TAG_SLUG_SCORE
          entry.reasons.push({ kind: 'slug', detail: `path matches "${token}"` })
        } else if (token.length < 3 && containsToken(bodyLower, token)) {
          const entry = ensure(page)
          entry.score += SHORT_BODY_SCORE
          entry.excerpt = buildExcerpt(page.body, token)
          entry.reasons.push({ kind: 'body', detail: `short term "${token}" in body` })
        }
      }
    }
  }

  // Signal 3: Precomputed FTS5 BM25 hits
  for (const [rank, hit] of ftsHits.entries()) {
    const page = pageByPath.get(hit.path)
    if (page === undefined) continue
    if (page.frontmatter.status === 'superseded' && !scores.get(page.path)?.pinned) continue
    const entry = ensure(page)
    entry.score += Math.max(FTS_MIN_SCORE, FTS_TOP_SCORE - rank * FTS_RANK_DECAY)
    if (hit.excerpt !== '') entry.excerpt = hit.excerpt
    entry.reasons.push({ kind: 'fts', detail: 'full-text match' })
  }

  // Signal 4: 1-hop [[wikilinks]] expansion around the top primary hits
  const primaryRanked = [...scores.values()]
    .filter(entry => entry.score > 0 && (entry.pinned || entry.page.frontmatter.status !== 'superseded'))
    .sort(compareAccumulators)
    .slice(0, MAX_LINK_SEEDS)

  if (primaryRanked.length > 0) {
    const linkIndex = buildLinkLookup(pages)
    for (const seed of primaryRanked) {
      const neighbors = collectOneHopNeighbors(seed.page, pages, linkIndex)
      for (const neighbor of neighbors) {
        if (neighbor.frontmatter.status === 'superseded') continue
        if (scores.has(neighbor.path)) continue
        const entry = ensure(neighbor)
        entry.score += LINK_HOP_SCORE
        entry.explicitMode = 'summary'
        entry.reasons.push({
          kind: 'link',
          from: seed.page.path,
          detail: `linked with ${seed.page.path}`,
        })
      }
    }
  }

  const excluded = request.excludePaths ?? new Set<string>()
  const ranked = [...scores.values()]
    .filter(entry => entry.score > 0)
    .filter(entry => entry.pinned || entry.page.frontmatter.status !== 'superseded')
    .filter(entry => !excluded.has(entry.page.path))
    .sort(compareAccumulators)
    .slice(0, maxPages)

  const hits: WikiRouteHit[] = ranked.map((entry, index) => {
    const mode: WikiRouteMode = entry.explicitMode !== null
      ? entry.explicitMode
      : index === 0 && entry.score >= AUTO_FULL_SCORE_FLOOR
        ? 'full'
        : 'summary'
    return {
      path: entry.page.path,
      title: entry.page.frontmatter.title,
      type: entry.page.frontmatter.type,
      status: entry.page.frontmatter.status,
      updated: entry.page.frontmatter.updated,
      tags: entry.page.frontmatter.tags,
      score: entry.score,
      mode,
      excerpt: entry.excerpt,
      reasons: entry.reasons,
      disputed: entry.page.frontmatter.status === 'disputed' || entry.page.frontmatter.contradicts.length > 0,
      contradicts: entry.page.frontmatter.contradicts,
    }
  })

  const packed = formatRouteFrame(hits, pageByPath, maxChars)
  return { hits, previewText: packed.text, truncated: packed.truncated }
}

/** Static wrapper prefix/suffix lines around packed route chunks (excluding the dynamic `paths` value). */
const FRAME_INTRO = 'Routed knowledge from the wiki vault (use `wiki_read` to expand any summary entry):'
const FRAME_BASE_OVERHEAD = `<prism-wiki-context paths="">\n${FRAME_INTRO}\n\n\n</prism-wiki-context>`.length

/**
 * Format ranked route hits into a progressive-disclosure `<prism-wiki-context>`
 * block strictly bounded by `maxChars`.
 * @param hits - ranked hits to pack.
 * @param pageByPath - full page lookup for `full`-mode hits.
 * @param maxChars - total character ceiling for the packed frame.
 * @returns packed text (empty when zero hits fit) and whether the budget truncated content.
 */
function formatRouteFrame(
  hits: readonly WikiRouteHit[],
  pageByPath: ReadonlyMap<string, WikiPage>,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (hits.length === 0) return { text: '', truncated: false }
  const includedPaths: string[] = []
  const chunks: string[] = []
  let truncated = false
  let pathsChars = 0
  let chunksChars = 0

  for (const hit of hits) {
    const pathAdd = includedPaths.length === 0 ? hit.path.length : hit.path.length + 1
    const sepAdd = chunks.length === 0 ? 0 : 2
    const remaining = maxChars - FRAME_BASE_OVERHEAD - pathsChars - pathAdd - chunksChars - sepAdd
    if (remaining <= 0) {
      truncated = true
      break
    }

    const reasonText = hit.reasons.map(reason => `${reason.kind}:${reason.detail}`).join('; ')
    const disputeNote = hit.disputed
      ? ` [DISPUTED${hit.contradicts.length > 0 ? `: contradicts ${hit.contradicts.join(', ')}` : ''}]`
      : ''
    const tagNote = hit.tags.length > 0 ? ` · tags: ${hit.tags.join(', ')}` : ''

    let block: string
    if (hit.mode === 'full') {
      const stored = pageByPath.get(hit.path)
      const header = `### ${hit.path} — ${hit.title} (${hit.type} · ${hit.status}${tagNote})${disputeNote}\nMatched via: ${reasonText}\n\n`
      /* v8 ignore next -- every hit in routePages originates from pageByPath. */
      const body = stored?.body ?? hit.excerpt
      const bodyBudget = remaining - header.length
      if (bodyBudget <= 20) {
        block = formatSummaryLine(hit, tagNote, disputeNote, reasonText)
        truncated = true
      } else if (body.length > bodyBudget) {
        block = `${header}${body.slice(0, Math.max(0, bodyBudget - 1))}…`
        truncated = true
      } else {
        block = `${header}${body}`
      }
    } else {
      block = formatSummaryLine(hit, tagNote, disputeNote, reasonText)
    }

    if (block.length > remaining) {
      if (chunks.length === 0 && remaining >= 24) {
        block = `${block.slice(0, remaining - 1)}…`
        truncated = true
      } else {
        truncated = true
        break
      }
    }
    chunks.push(block)
    includedPaths.push(hit.path)
    pathsChars += pathAdd
    chunksChars += sepAdd + block.length
  }

  if (chunks.length === 0) return { text: '', truncated }

  const text = [
    `<prism-wiki-context paths="${includedPaths.join(',')}">`,
    FRAME_INTRO,
    '',
    chunks.join('\n\n'),
    '</prism-wiki-context>',
  ].join('\n')
  return { text, truncated }
}

/** Render one compact catalog card line for `summary`-mode hits. */
function formatSummaryLine(hit: WikiRouteHit, tagNote: string, disputeNote: string, reasonText: string): string {
  const lead = hit.excerpt !== '' ? ` — ${hit.excerpt}` : ''
  return `- [[${hit.path}]] — ${hit.title} (${hit.type} · ${hit.status}${tagNote})${disputeNote} — via ${reasonText}${lead}`
}

/** Evaluate whether every non-empty predicate on a rule matches the incoming request. */
function ruleMatchesRequest(
  rule: WikiRouteRule,
  workspace: string | undefined,
  queryLower: string,
  tokens: readonly string[],
): boolean {
  if (rule.workspace.length > 0) {
    if (workspace === undefined || !rule.workspace.some(pattern => matchesWorkspacePattern(workspace, pattern))) {
      return false
    }
  }
  if (rule.keywords.length > 0) {
    if (!rule.keywords.some(keyword => queryLower.includes(keyword.toLowerCase()))) return false
  }
  if (rule.tags.length > 0 && rule.workspace.length === 0 && rule.keywords.length === 0) {
    if (!rule.tags.some(tag => tokens.includes(tag) || queryLower.includes(tag))) return false
  }
  return true
}

/** Resolve exact page paths and directory prefixes listed in `rule.pages`. */
function resolveRuleTargets(rule: WikiRouteRule, pages: readonly WikiPage[]): readonly WikiPage[] {
  const matched: WikiPage[] = []
  const seen = new Set<string>()
  for (const target of rule.pages) {
    const clean = target.trim().replace(/\\/g, '/').toLowerCase()
    const isDir = clean.endsWith('/')
    for (const page of pages) {
      if (seen.has(page.path)) continue
      const pageLower = page.path.toLowerCase()
      const matchesTarget = isDir
        ? pageLower.startsWith(clean)
        : pageLower === clean || pageLower === `${clean}.md`
      if (!matchesTarget) continue
      if (rule.tags.length > 0 && !rule.tags.some(tag => page.frontmatter.tags.includes(tag))) continue
      seen.add(page.path)
      matched.push(page)
    }
  }
  return matched
}

/** Build a lowercased lookup map from link target forms to parsed pages. */
function buildLinkLookup(pages: readonly WikiPage[]): ReadonlyMap<string, WikiPage> {
  const map = new Map<string, WikiPage>()
  for (const page of pages) {
    const keys = [
      pagePathWithoutExtension(page.path).toLowerCase(),
      pageStem(page.path).toLowerCase(),
      ...page.frontmatter.aliases.map(alias => alias.trim().toLowerCase()),
    ]
    for (const key of keys) {
      if (key !== '' && !map.has(key)) map.set(key, page)
    }
  }
  return map
}

/** Collect 1-hop outgoing and incoming wikilink neighbors for one seed page. */
function collectOneHopNeighbors(
  seed: WikiPage,
  pages: readonly WikiPage[],
  lookup: ReadonlyMap<string, WikiPage>,
): readonly WikiPage[] {
  const seen = new Set<string>([seed.path])
  const neighbors: WikiPage[] = []
  const add = (page: WikiPage): void => {
    if (seen.has(page.path)) return
    seen.add(page.path)
    neighbors.push(page)
  }

  for (const target of extractWikiLinks(seed.body)) {
    const resolved = lookup.get(normalizeTarget(target))
    if (resolved !== undefined) add(resolved)
  }
  for (const other of pages) {
    if (seen.has(other.path)) continue
    for (const target of extractWikiLinks(other.body)) {
      if (lookup.get(normalizeTarget(target))?.path === seed.path) {
        add(other)
        break
      }
    }
  }
  return neighbors
}

/** Normalize a wikilink target into its lookup key. */
function normalizeTarget(target: string): string {
  let value = target.trim().replace(/\\/g, '/').toLowerCase()
  if (value.startsWith('./')) value = value.slice(2)
  if (value.startsWith('wiki/')) value = value.slice(5)
  if (value.endsWith('.md')) value = value.slice(0, -3)
  return value
}

/** Extract the final path segment of a workspace directory. */
function workspaceBasename(workspace: string): string {
  const normalized = workspace.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const slash = normalized.lastIndexOf('/')
  return slash === -1 ? normalized : normalized.slice(slash + 1)
}

/** Build a short excerpt centered around the first match of `token`, or the opening text. */
function buildExcerpt(body: string, token: string): string {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  if (collapsed === '') return ''
  const index = collapsed.toLowerCase().indexOf(token.toLowerCase())
  if (index < 0 || collapsed.length <= EXCERPT_MAX_CHARS) {
    return collapsed.length <= EXCERPT_MAX_CHARS ? collapsed : `${collapsed.slice(0, EXCERPT_MAX_CHARS - 1)}…`
  }
  const start = Math.max(0, index - 40)
  const end = Math.min(collapsed.length, start + EXCERPT_MAX_CHARS - 2)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < collapsed.length ? '…' : ''
  return `${prefix}${collapsed.slice(start, end)}${suffix}`
}

/** Extract the opening non-heading prose snippet of a page body. */
function leadExcerpt(body: string): string {
  for (const block of body.split(/\n\s*\n/)) {
    const cleaned = block.replace(/\s+/g, ' ').trim()
    if (cleaned === '' || /^(#{1,6}\s|>|\||```)/.test(cleaned)) continue
    return cleaned.length <= EXCERPT_MAX_CHARS ? cleaned : `${cleaned.slice(0, EXCERPT_MAX_CHARS - 1)}…`
  }
  return ''
}

/** Strip a `.md` suffix from a page path. */
function pagePathWithoutExtension(path: WikiPagePath): string {
  /* v8 ignore next -- vault page paths always carry a .md suffix. */
  return path.endsWith('.md') ? path.slice(0, -3) : path
}

/** Extract the filename stem of a page path. */
function pageStem(path: WikiPagePath): string {
  const withoutExt = pagePathWithoutExtension(path)
  const slash = withoutExt.lastIndexOf('/')
  return slash === -1 ? withoutExt : withoutExt.slice(slash + 1)
}

/** Order accumulators by score descending, then by path ascending. */
function compareAccumulators(left: ScoreAccumulator, right: ScoreAccumulator): number {
  if (right.score !== left.score) return right.score - left.score
  return compareStrings(left.page.path, right.page.path)
}

/** Match ASCII tokens on alphanumeric boundaries and CJK tokens as substrings. */
function containsToken(haystackLower: string, tokenLower: string): boolean {
  if (!/^[a-z0-9][a-z0-9_.-]*$/.test(tokenLower)) return haystackLower.includes(tokenLower)
  const escaped = tokenLower.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(haystackLower)
}

/** Stable code-unit string comparison over distinct page paths. */
function compareStrings(left: string, right: string): number {
  /* v8 ignore next -- callers compare distinct page paths. */
  if (left === right) return 0
  return left < right ? -1 : 1
}

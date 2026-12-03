/**
 * Deterministic multi-signal Knowledge Router tests: token extraction,
 * workspace matching, declarative rules, metadata/short-token matching,
 * FTS5 hit merging, 1-hop wikilink expansion, status filtering, exclusions,
 * and progressive-disclosure packing under character budgets.
 */

import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  extractInjectedWikiPaths, extractQueryTokens, fallbackMetadataSearch,
  hasShortQueryToken, matchesWorkspacePattern, routePages,
} from '../src/router.ts'
import type { WikiPage, WikiPagePath, WikiRouteRule, WikiSearchHit } from '../src/types.ts'

const pathOf = (value: string): WikiPagePath => brandString<WikiPagePath>(value)

function makePage(
  path: string,
  overrides: {
    title?: string
    type?: WikiPage['frontmatter']['type']
    status?: WikiPage['frontmatter']['status']
    tags?: readonly string[]
    aliases?: readonly string[]
    contradicts?: readonly string[]
    body?: string
  } = {},
): WikiPage {
  return {
    path: pathOf(path),
    frontmatter: {
      title: overrides.title ?? path,
      type: overrides.type ?? 'concept',
      status: overrides.status ?? 'current',
      updated: '2026-12-02',
      tags: overrides.tags ?? [],
      sources: [],
      aliases: overrides.aliases ?? [],
      confidence: null,
      contradicts: overrides.contradicts ?? [],
    },
    body: overrides.body ?? 'Opening paragraph describing the subject.',
    revision: `rev-${path}`,
  }
}

describe('token extraction and workspace patterns', () => {
  it('extracts ASCII words and CJK runs plus bigrams while ignoring 1-char noise and trailing punctuation', () => {
    expect(extractQueryTokens('a Go DB 知识路由 x')).toEqual(['go', 'db', '知识路由', '知识', '识路', '路由'])
    expect(extractQueryTokens('Explain Go. Check DB-v2!')).toEqual(['explain', 'go', 'check', 'db-v2'])
    expect(hasShortQueryToken('Go')).toBe(true)
    expect(hasShortQueryToken('Explain Go.')).toBe(true)
    expect(hasShortQueryToken('architecture')).toBe(false)
  })

  it('matches workspace substrings and wildcards across path separators', () => {
    expect(matchesWorkspacePattern('C:\\Users\\dev\\prism-agent', 'prism-agent')).toBe(true)
    expect(matchesWorkspacePattern('C:\\Users\\dev\\prism-agent', '*/prism-*')).toBe(true)
    expect(matchesWorkspacePattern('/srv/other', '*/prism-*')).toBe(false)
    expect(matchesWorkspacePattern('', 'prism')).toBe(false)
    expect(matchesWorkspacePattern('/srv/a', '')).toBe(false)
  })

  it('extracts injected paths from one or more context frames', () => {
    const text = '<prism-wiki-context paths="overview.md, concepts/go.md">x</prism-wiki-context>\n<prism-wiki-context paths="concepts/go.md, , entities/db.md">y</prism-wiki-context>'
    expect(extractInjectedWikiPaths(text)).toEqual(['overview.md', 'concepts/go.md', 'entities/db.md'])
  })
})

describe('fallbackMetadataSearch', () => {
  it('matches short terms (<3 chars) across title, aliases, tags, slug, and body with filter narrowing', () => {
    const pages = [
      makePage('concepts/go.md', { title: 'Go Runtime', tags: ['lang'], body: 'Fast concurrency.' }),
      makePage('concepts/db.md', { title: 'Database', aliases: ['DB'], tags: ['storage'], body: 'Durable WAL.' }),
      makePage('entities/notes.md', { title: 'Notes', type: 'entity', tags: ['go'], body: 'Mentions go briefly.' }),
      makePage('concepts/long.md', { title: 'Long', body: `${'a'.repeat(80)} db ${'b'.repeat(200)}` }),
      makePage('concepts/empty.md', { title: 'Empty', body: '' }),
    ]

    const hits = fallbackMetadataSearch(pages, 'Go', { limit: 5 })
    expect(hits.map(hit => hit.path)).toEqual(['concepts/go.md', 'entities/notes.md'])

    const aliasHit = fallbackMetadataSearch(pages, 'DB', { limit: 5 })
    expect(aliasHit[0]?.path).toBe('concepts/db.md')
    expect(aliasHit[1]?.excerpt).toContain('db')

    const filtered = fallbackMetadataSearch(pages, 'Go', { type: 'entity', status: 'current', tags: ['go'], limit: 5 })
    expect(filtered.map(hit => hit.path)).toEqual(['entities/notes.md'])

    expect(fallbackMetadataSearch(pages, 'Go', { limit: 0 })).toEqual([])
    expect(fallbackMetadataSearch(pages, 'x', { limit: 5 })).toEqual([])
    expect(fallbackMetadataSearch([makePage('concepts/empty.md', { title: 'Go', body: '' })], 'Go', { limit: 5 })[0]?.excerpt).toBe('')
  })
})

describe('routePages', () => {
  it('returns empty results when there are no pages or zero budgets', () => {
    const pages = [makePage('overview.md', { type: 'overview', title: 'Overview' })]
    expect(routePages([], [], { query: 'overview' })).toEqual({ hits: [], previewText: '', truncated: false })
    expect(routePages(pages, [], { query: 'overview', maxPages: 0 })).toEqual({ hits: [], previewText: '', truncated: false })
    expect(routePages(pages, [], { query: 'overview', maxChars: 0 })).toEqual({ hits: [], previewText: '', truncated: false })
  })

  it('combines declarative rules, metadata, FTS5 hits, and 1-hop wikilinks with explainable reasons', () => {
    const pages = [
      makePage('overview.md', { type: 'overview', title: 'Overview', body: 'Start here. See [[concepts/routing]].' }),
      makePage('concepts/routing.md', { title: 'Knowledge Routing', tags: ['routing'], body: 'Multi-signal router.' }),
      makePage('concepts/go.md', { title: 'Go', aliases: ['Golang'], tags: ['lang'], body: 'Short-token topic.' }),
      makePage('entities/neighbor.md', { type: 'entity', title: 'Neighbor', body: 'Back-references [[concepts/routing]].' }),
      makePage('concepts/old.md', { title: 'Old Routing', status: 'superseded', body: 'Retired page.' }),
      makePage('concepts/disputed.md', {
        title: 'Disputed Claim',
        status: 'disputed',
        tags: ['routing'],
        contradicts: ['concepts/routing.md'],
        body: 'Disagrees with routing.',
      }),
    ]
    const rules: readonly WikiRouteRule[] = [
      {
        id: 'ws-overview',
        description: 'Pin overview for prism-agent',
        enabled: true,
        workspace: ['*/prism-agent'],
        keywords: [],
        tags: [],
        pages: ['overview.md'],
        mode: 'full',
        priority: 10,
      },
      {
        id: 'disabled-rule',
        description: 'Ignored',
        enabled: false,
        workspace: [],
        keywords: [],
        tags: [],
        pages: ['concepts/old.md'],
        mode: 'full',
        priority: 50,
      },
      {
        id: 'kw-miss',
        description: 'Keyword miss',
        enabled: true,
        workspace: [],
        keywords: ['unrelated-keyword'],
        tags: [],
        pages: ['concepts/old.md'],
        mode: 'summary',
        priority: 0,
      },
      {
        id: 'tag-rule',
        description: '',
        enabled: true,
        workspace: [],
        keywords: [],
        tags: ['routing'],
        pages: ['concepts/'],
        mode: 'summary',
        priority: 5,
      },
    ]
    const ftsHits: readonly WikiSearchHit[] = [
      {
        path: pathOf('concepts/routing.md'),
        title: 'Knowledge Routing',
        type: 'concept',
        status: 'current',
        updated: '2026-12-02',
        excerpt: 'Multi-signal router.',
      },
      {
        path: pathOf('concepts/ghost.md'),
        title: 'Ghost',
        type: 'concept',
        status: 'current',
        updated: '2026-12-02',
        excerpt: '',
      },
    ]

    const result = routePages(
      pages,
      rules,
      { query: 'How does routing work in Go?', workspace: 'C:\\repo\\prism-agent', maxPages: 6, maxChars: 6000 },
      ftsHits,
    )

    expect(result.hits.some(hit => hit.path === 'concepts/old.md')).toBe(false)
    expect(result.hits[0]?.path).toBe('concepts/routing.md')
    expect(result.hits.some(hit => hit.path === 'overview.md' && hit.mode === 'full')).toBe(true)
    expect(result.hits.some(hit => hit.path === 'concepts/go.md')).toBe(true)
    expect(result.hits.some(hit => hit.path === 'entities/neighbor.md' && hit.reasons.some(r => r.kind === 'link'))).toBe(true)
    const disputed = result.hits.find(hit => hit.path === 'concepts/disputed.md')
    expect(disputed?.disputed).toBe(true)
    expect(result.previewText).toContain('<prism-wiki-context paths="')
    expect(result.previewText).toContain('[DISPUTED: contradicts concepts/routing.md]')
  })

  it('respects excludePaths, pinned superseded pages, short-body matches, and tight character budgets', () => {
    const pages = [
      makePage('concepts/pinned.md', { status: 'superseded', title: 'Pinned', body: 'X'.repeat(400) }),
      makePage('concepts/short.md', { title: 'Short', body: 'Details about db tuning.' }),
      makePage('concepts/slug-hit.md', { title: 'Unrelated Title', body: '# Heading only' }),
      makePage('concepts/long-lead.md', { title: 'Long Lead', body: 'W'.repeat(220) }),
    ]
    const rules: readonly WikiRouteRule[] = [{
      id: 'pin-superseded',
      description: 'Pin retired page explicitly',
      enabled: true,
      workspace: [],
      keywords: ['db'],
      tags: [],
      pages: ['concepts/pinned'],
      mode: 'full',
      priority: 0,
    }]

    const fullResult = routePages(pages, rules, { query: 'db slug-hit', maxPages: 5, maxChars: 260 })
    expect(fullResult.hits[0]?.path).toBe('concepts/pinned.md')
    expect(fullResult.truncated).toBe(true)
    expect(fullResult.previewText.length).toBeLessThanOrEqual(260)

    const veryTight = routePages(pages, rules, { query: 'db', maxPages: 5, maxChars: 500 })
    expect(veryTight.truncated).toBe(true)
    expect(veryTight.previewText.length).toBeLessThanOrEqual(500)

    const impossibleBudget = routePages(pages, rules, { query: 'db', maxPages: 5, maxChars: 100 })
    expect(impossibleBudget.truncated).toBe(true)
    expect(impossibleBudget.previewText).toBe('')

    const narrowFirstChunk = routePages(pages, rules, { query: 'db', maxPages: 5, maxChars: 190 })
    expect(narrowFirstChunk.truncated).toBe(true)
    expect(narrowFirstChunk.previewText.length).toBeLessThanOrEqual(190)

    const excluded = routePages(pages, rules, {
      query: 'db',
      excludePaths: new Set(['concepts/pinned.md', 'concepts/short.md']),
      maxPages: 5,
      maxChars: 6000,
    })
    expect(excluded.hits).toEqual([])
    expect(excluded.previewText).toBe('')
  })

  it('auto-promotes the top non-rule high-score hit to full mode and handles workspace-miss rules', () => {
    const pages = [
      makePage('concepts/auth.md', { title: 'Auth Flow', aliases: ['OAuth'], body: 'Detailed auth flow.' }),
      makePage('concepts/other.md', { title: 'Other', body: 'See [[auth]].' }),
    ]
    const rules: readonly WikiRouteRule[] = [{
      id: 'ws-only',
      description: 'Needs workspace',
      enabled: true,
      workspace: ['specific-repo'],
      keywords: [],
      tags: [],
      pages: ['concepts/other.md'],
      mode: 'full',
      priority: 0,
    }]

    const result = routePages(pages, rules, { query: 'OAuth' })
    expect(result.hits[0]?.path).toBe('concepts/auth.md')
    expect(result.hits[0]?.mode).toBe('full')
    expect(result.hits[1]?.path).toBe('concepts/other.md')
    expect(result.hits[1]?.mode).toBe('summary')
  })

  it('covers status/tag filter misses, tie-breaking, wiki/link prefixes, disputed without contradicts, and summary overflow', () => {
    const pages = [
      makePage('concepts/z.md', { title: 'Go', status: 'stub', tags: ['a'], body: 'B'.repeat(240) }),
      makePage('concepts/a.md', { title: 'Go', status: 'disputed', tags: ['b'], body: 'See [[./z.md]] and [[wiki/concepts/b.md]].' }),
      makePage('concepts/b.md', { title: 'Go', status: 'current', tags: ['b'], body: 'Short.' }),
      makePage('concepts/sup.md', { title: 'Superseded', status: 'superseded', body: 'Retired.' }),
      makePage('concepts/leadless.md', { title: 'Leadless', body: '# Only heading' }),
    ]

    // fallbackMetadataSearch: status mismatch, tag mismatch, tie-breaking (a < b < z), long body without token match in body
    const narrowStatus = fallbackMetadataSearch(pages, 'Go', { status: 'current', limit: 5 })
    expect(narrowStatus.map(hit => hit.path)).toEqual(['concepts/b.md'])
    const narrowTags = fallbackMetadataSearch(pages, 'Go', { tags: ['b'], limit: 5 })
    expect(narrowTags.map(hit => hit.path)).toEqual(['concepts/a.md', 'concepts/b.md'])
    const tied = fallbackMetadataSearch(pages, 'Go', { limit: 5 })
    expect(tied.map(hit => hit.path)).toEqual(['concepts/a.md', 'concepts/b.md', 'concepts/z.md'])
    expect(tied[2]?.excerpt.endsWith('…')).toBe(true)

    // routePages: tag-only rule miss, superseded FTS hit skipped, FTS empty excerpt, disputed without contradicts,
    // workspace without slash, summary overflow breaking loop, bare query with no tokens
    const rules: readonly WikiRouteRule[] = [
      {
        id: 'tag-miss',
        description: 'Misses when tag absent',
        enabled: true,
        workspace: [],
        keywords: [],
        tags: ['nonexistent-tag'],
        pages: ['concepts/a.md'],
        mode: 'summary',
        priority: 0,
      },
      {
        id: 'pin-many',
        description: 'Pin multiple summary pages',
        enabled: true,
        workspace: ['repo'],
        keywords: [],
        tags: [],
        pages: ['concepts/a.md', 'concepts/b.md', 'concepts/z.md', 'concepts/leadless.md'],
        mode: 'summary',
        priority: 0,
      },
    ]
    const ftsHits: readonly WikiSearchHit[] = [
      {
        path: pathOf('concepts/sup.md'),
        title: 'Superseded',
        type: 'concept',
        status: 'superseded',
        updated: '2026-12-02',
        excerpt: 'Retired',
      },
      {
        path: pathOf('concepts/leadless.md'),
        title: 'Leadless',
        type: 'concept',
        status: 'current',
        updated: '2026-12-02',
        excerpt: '',
      },
    ]
    const routed = routePages(pages, rules, { query: 'Go', workspace: 'repo', maxPages: 5, maxChars: 420 }, ftsHits)
    expect(routed.hits.some(hit => hit.path === 'concepts/sup.md')).toBe(false)
    expect(routed.previewText).toContain('[DISPUTED]')
    expect(routed.previewText.length).toBeLessThanOrEqual(420)
    expect(routed.truncated).toBe(true)

    const emptyTokens = routePages([makePage('concepts/one.md', { title: 'One', body: 'Two' })], [], { query: 'x' })
    expect(emptyTokens.hits).toEqual([])

    // 2-char CJK run (run.length === 2), multi-token fallback, duplicate rule targets + full-mode precedence,
    // superseded 1-hop neighbor skipped, duplicate outgoing links + unrelated incoming link, excerpt at start/end
    expect(extractQueryTokens('路由')).toEqual(['路由'])
    const multiFallback = fallbackMetadataSearch([
      makePage('concepts/multi.md', { title: 'Go', tags: ['db'], body: `db ${'x'.repeat(200)} tail` }),
      makePage('concepts/early.md', { title: 'Early', body: `lead db ${'x'.repeat(200)}` }),
      makePage('concepts/tail.md', { title: 'End', body: `${'x'.repeat(200)} db` }),
    ], 'Go db tail', { limit: 5 })
    expect(multiFallback[0]?.excerpt.startsWith('db')).toBe(true)
    expect(multiFallback[1]?.excerpt.endsWith('db')).toBe(true)
    expect(multiFallback[2]?.excerpt.startsWith('lead db')).toBe(true)

    const dupPages = [
      makePage('concepts/seed.md', { title: 'Seed', body: 'Links [[target]], [[concepts/target]], [[retired]], and [[ghost]].' }),
      makePage('concepts/target.md', { title: 'Target', body: '# Heading only' }),
      makePage('concepts/retired.md', { title: 'Retired', status: 'superseded', body: 'Old.' }),
      makePage('concepts/other.md', { title: 'Other', body: 'See [[unrelated]].' }),
    ]
    const dupRules: readonly WikiRouteRule[] = [
      {
        id: 'r-full', description: '', enabled: true, workspace: [], keywords: ['seed'], tags: [],
        pages: ['concepts/seed.md', 'concepts/seed'], mode: 'full', priority: 0,
      },
      {
        id: 'r-sum', description: '', enabled: true, workspace: [], keywords: ['seed'], tags: [],
        pages: ['concepts/seed.md'], mode: 'summary', priority: 0,
      },
    ]
    const dupRouted = routePages(dupPages, dupRules, { query: 'seed' })
    expect(dupRouted.hits[0]?.mode).toBe('full')
    expect(dupRouted.hits.some(hit => hit.path === 'concepts/target.md')).toBe(true)
    expect(dupRouted.hits.some(hit => hit.path === 'concepts/retired.md')).toBe(false)
  })
})

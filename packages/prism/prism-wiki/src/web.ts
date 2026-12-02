/**
 * Browser-facing wiki operations: exact Fetch routes under Connection's shared
 * `/api` channel. Every route answers one `WikiResponse` envelope, and every
 * operation delegates to `ctx.wikiVault`, so the Knowledge page reads and writes
 * the same vault the model's `wiki_*` tools do.
 *
 * Each request body is validated against the wire types in `web-contract.ts`
 * before any vault method sees it. Semantic rules — path legality, frontmatter
 * agreement with the page's directory, revision freshness — stay with the
 * service.
 *
 * Routes rather than a channel: a plugin-registered RPC channel is created
 * through `HostConnectionService`'s own context, which does not inject
 * `webServer`, so `ctx.connection.rpc.handle()` throws at load. The exact
 * Fetch-route registry has no such dependency.
 *
 * `webServer` is declared because Connection's registries read services through
 * the CALLER's context: `HostConnectionService.fetch` is a getter, and Cordis
 * invokes a service getter with `this.ctx` rebound to the reader, so anything
 * that registry touches resolves against this plugin's `inject` set. Declaring
 * it also keeps the row pending — rather than failing — in a profile that
 * composes no web server, which is the same profile that composes no browser
 * Connection.
 * @module @prism/prism-wiki/web
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
// Type-only: activates the `ctx.connection` Context merge these routes register on.
import type {} from '@deepseek-ai/dsh-client-connection'
// Type-only: activates the `ctx.webServer` Context merge this row declares.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { WikiCandidateError, WikiVaultError, brandPagePath, brandSourcePath } from './service.ts'
import type {
  WikiPage, WikiPageDraft, WikiPagePath, WikiPageStatus, WikiPageType,
  WikiReviewDispatchRequest, WikiRouteMode, WikiRouteRule, WikiSearchFilter,
} from './types.ts'
import type {
  WikiCandidateMutationValue, WikiCandidatesValue, WikiDeleteValue, WikiLintValue, WikiListValue,
  WikiPagePayload, WikiPageSummary, WikiReadValue, WikiRenameValue, WikiResponse,
  WikiReviewDispatchApiValue, WikiRouteApiValue, WikiRoutesValue, WikiSaveValue, WikiSchemaValue,
  WikiSearchValue, WikiSourceAddValue, WikiSourceValue, WikiSourcesValue,
} from './web-contract.ts'

/** Plugin name the Cordis loader reports for this row. */
export const name = 'prism-wiki-web'

/** The vault, the Fetch registry the routes register on, and the web server the row stays pending without. */
export const inject = ['wikiVault', 'connection', 'webServer'] as const

/** Path prefix every route of this plugin owns below Connection's `/api` channel. */
const BASE = '/api/prism-wiki'

/** Hits one search answers with when its body states no limit; the vault's configured cap still applies on top. */
const DEFAULT_SEARCH_LIMIT = 20

/** Page kinds the vault accepts; mirrors `WikiPageType`. */
const PAGE_TYPES = [
  'overview',
  'entity',
  'concept',
  'source',
  'comparison',
  'synthesis',
] as const satisfies readonly WikiPageType[]

/** Page states the vault accepts; mirrors `WikiPageStatus`. */
const PAGE_STATUSES = [
  'current',
  'stub',
  'superseded',
  'disputed',
] as const satisfies readonly WikiPageStatus[]

/**
 * Frontmatter one save body carries. `title`, `type`, `tags`, `updated`, and
 * `status` are required; the remaining four fields are optional on the wire and
 * take their empty value here.
 */
const frontmatterBody = z.object({
  title: z.string(),
  type: z.enum(PAGE_TYPES),
  tags: z.array(z.string()),
  updated: z.string(),
  status: z.enum(PAGE_STATUSES),
  sources: z.array(z.string()).default([]),
  aliases: z.array(z.string()).default([]),
  confidence: z.number().nullable().default(null),
  contradicts: z.array(z.string()).default([]),
})

/** One JSON body addressing a page by vault-relative path. */
const pathBody = z.object({ path: z.string().min(1) })

/** One JSON body carrying a page write; a stated revision is echoed to the service so a stale editor is refused. */
const saveBody = z.object({
  path: z.string().min(1),
  frontmatter: frontmatterBody,
  body: z.string(),
  expectedRevision: z.string().min(1).optional(),
})

/** One JSON body carrying a literal search with optional narrowing. */
const searchBody = z.object({
  query: z.string(),
  type: z.enum(PAGE_TYPES).optional(),
  tags: z.array(z.string()).optional(),
  status: z.enum(PAGE_STATUSES).optional(),
  limit: z.number().int().min(1).optional(),
})

/** One JSON body carrying a raw-source read; the deployment's character cap still applies. */
const sourceBody = z.object({
  path: z.string().min(1),
  maxChars: z.number().int().min(1).optional(),
})

/** Packing modes admitted in `routes.yml`. */
const ROUTE_MODES = ['full', 'summary'] as const satisfies readonly WikiRouteMode[]

/** One JSON body carrying a knowledge-routing test/lookup request. */
const routeBody = z.object({
  query: z.string(),
  workspace: z.string().optional(),
  maxPages: z.number().int().min(1).optional(),
  maxChars: z.number().int().min(1).optional(),
})

/** One routing rule on the wire. */
const routeRuleBody = z.object({
  id: z.string().min(1),
  description: z.string().default(''),
  enabled: z.boolean().default(true),
  workspace: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  pages: z.array(z.string()).min(1),
  mode: z.enum(ROUTE_MODES).default('summary'),
  priority: z.number().int().default(0),
})

/** One JSON body saving `routes.yml`. */
const routesSaveBody = z.object({
  rules: z.array(routeRuleBody),
  expectedRevision: z.string().min(1).nullable().optional(),
})

/** One JSON body adding a new raw source. */
const sourceAddBody = z.object({
  path: z.string().min(1),
  text: z.string().min(1),
})

/** One JSON body queuing a manual review candidate. */
const candidateAddBody = z.object({
  title: z.string().min(1),
  summary: z.string().min(1),
  workspace: z.string().optional(),
})

/** One JSON body dismissing a pending review candidate. */
const candidateDismissBody = z.object({
  id: z.string().min(1),
  note: z.string().optional(),
})

/** One JSON body dispatching an operator-approved Review-Compiler Agent session. */
const reviewDispatchBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('candidate'), candidateId: z.string().min(1) }),
  z.object({ kind: z.literal('source'), path: z.string().min(1) }),
  z.object({ kind: z.literal('lint') }),
  z.object({ kind: z.literal('query'), query: z.string().min(1), pages: z.array(z.string().min(1)).optional() }),
])

/** One JSON body deleting one wiki page. */
const deleteBody = z.object({
  path: z.string().min(1),
  expectedRevision: z.string().min(1).optional(),
})

/** One JSON body renaming or moving one wiki page. */
const renameBody = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
  expectedRevision: z.string().min(1).optional(),
})

/** One JSON body saving `<vaultRoot>/AGENTS.md`. */
const schemaSaveBody = z.object({
  text: z.string(),
  expectedRevision: z.string().min(1).optional(),
})

/**
 * Refuse a browser write that carries no revision while the vault already holds
 * the page. A browser draft without a revision is a creation, so the page it
 * would replace is reported back instead of overwritten; a stored page that
 * cannot be parsed is still refused, with no page to compare.
 * @param ctx - Registrant context carrying the vault service.
 * @param path - The page the save addresses.
 * @returns Nothing, when the path is free or the caller sent a revision.
 * @throws WikiVaultError with code `WIKI_REVISION_CONFLICT` when the page exists.
 */
async function refuseOverwrite(ctx: Context, path: WikiPagePath): Promise<void> {
  let stored: WikiPage
  try {
    stored = (await ctx.wikiVault.read(path)).page
  } catch (error) {
    if (error instanceof WikiVaultError && error.code === 'WIKI_PAGE_NOT_FOUND') return
    // An unparsable stored page cannot be compared, but it must not be replaced
    // by a write that never saw it.
    if (error instanceof WikiVaultError && error.code === 'WIKI_FRONTMATTER_INVALID') {
      throw new WikiVaultError(
        `page "${path}" exists but its frontmatter cannot be parsed, so this save would replace it unseen`,
        'WIKI_REVISION_CONFLICT',
      )
    }
    throw error
  }
  throw new WikiVaultError(
    `page "${path}" already exists: load it and save with its revision to replace it`,
    'WIKI_REVISION_CONFLICT',
    stored,
  )
}

/**
 * Register every browser route on Connection's shared Fetch registry.
 * @param ctx - Registrant context carrying `ctx.wikiVault` and `ctx.connection`.
 * @returns Nothing; every route is an effect that leaves with this plugin's fiber.
 */
export function apply(ctx: Context): void {
  /** Register one route so its contribution leaves with this plugin's fiber. */
  const route = (
    routeName: string,
    path: string,
    serve: (request: Request) => Promise<Response>,
  ): void => {
    ctx.effect(
      () => ctx.connection.fetch.register({
        path,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: request => guard(() => serve(request)),
      } satisfies ConnectionFetchRoute),
      `prismWiki.web.${routeName}`,
    )
  }

  // The vault tree comes from the file layer the service itself lists for
  // `lint()` and `status()`, because a search hit carries no tags. The entries
  // arrive ordered by path, so the listing needs no sort of its own.
  route('list', `${BASE}/list`, async () => {
    const files = await ctx.wikiVault.ready()
    const pages: readonly WikiPageSummary[] = (await files.listPageEntries())
      .map(entry => ({
        path: entry.page.path.toString(),
        title: entry.page.frontmatter.title,
        type: entry.page.frontmatter.type,
        status: entry.page.frontmatter.status,
        updated: entry.page.frontmatter.updated,
        tags: entry.page.frontmatter.tags,
      }))
    const value: WikiListValue = { pages }
    return ok(value)
  })

  route('read', `${BASE}/read`, json(async (body) => {
    const { path } = pathBody.parse(body)
    const view = await ctx.wikiVault.read(brandPagePath(path))
    const value: WikiReadValue = {
      page: pagePayload(view.page),
      links: view.links.map(link => link.toString()),
      backlinks: view.backlinks.map(link => link.toString()),
      sources: view.sources,
    }
    return ok(value)
  }))

  route('search', `${BASE}/search`, json(async (body) => {
    const parsed = searchBody.parse(body)
    const filter: WikiSearchFilter = {
      ...(parsed.type === undefined ? {} : { type: parsed.type }),
      ...(parsed.tags === undefined ? {} : { tags: parsed.tags }),
      ...(parsed.status === undefined ? {} : { status: parsed.status }),
      limit: parsed.limit ?? DEFAULT_SEARCH_LIMIT,
    }
    const hits = await ctx.wikiVault.search(parsed.query, filter)
    const value: WikiSearchValue = { hits }
    return ok(value)
  }))

  route('save', `${BASE}/save`, json(async (body) => {
    const parsed = saveBody.parse(body)
    const path = brandPagePath(parsed.path)
    if (parsed.expectedRevision === undefined) await refuseOverwrite(ctx, path)
    const draft: WikiPageDraft = {
      path,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
      ...(parsed.expectedRevision === undefined ? {} : { expectedRevision: parsed.expectedRevision }),
    }
    const page = await ctx.wikiVault.write(draft)
    const value: WikiSaveValue = { page: pagePayload(page) }
    return ok(value)
  }))

  route('source', `${BASE}/source`, json(async (body) => {
    const parsed = sourceBody.parse(body)
    const slice = await ctx.wikiVault.readSource(brandSourcePath(parsed.path), parsed.maxChars)
    const value: WikiSourceValue = { path: parsed.path, text: slice.text, truncated: slice.truncated }
    return ok(value)
  }))

  route('lint', `${BASE}/lint`, async () => {
    const value: WikiLintValue = { report: await ctx.wikiVault.lint() }
    return ok(value)
  })

  route('route', `${BASE}/route`, json(async (body) => {
    const parsed = routeBody.parse(body)
    const result = await ctx.wikiVault.route({
      query: parsed.query,
      ...(parsed.workspace === undefined ? {} : { workspace: parsed.workspace }),
      ...(parsed.maxPages === undefined ? {} : { maxPages: parsed.maxPages }),
      ...(parsed.maxChars === undefined ? {} : { maxChars: parsed.maxChars }),
    })
    const value: WikiRouteApiValue = {
      hits: result.hits.map(hit => ({
        path: hit.path.toString(),
        title: hit.title,
        type: hit.type,
        status: hit.status,
        updated: hit.updated,
        tags: hit.tags,
        score: hit.score,
        mode: hit.mode,
        excerpt: hit.excerpt,
        reasons: hit.reasons.map(reason => ({
          kind: reason.kind,
          detail: reason.detail,
          ...(reason.ruleId === undefined ? {} : { ruleId: reason.ruleId }),
          ...(reason.from === undefined ? {} : { from: reason.from.toString() }),
        })),
        disputed: hit.disputed,
        contradicts: hit.contradicts,
      })),
      previewText: result.previewText,
      truncated: result.truncated,
    }
    return ok(value)
  }))

  route('routesGet', `${BASE}/routes-get`, async () => {
    const doc = await ctx.wikiVault.routes()
    const value: WikiRoutesValue = { rules: doc.rules, revision: doc.revision }
    return ok(value)
  })

  route('routesSave', `${BASE}/routes-save`, json(async (body) => {
    const parsed = routesSaveBody.parse(body)
    const rules: readonly WikiRouteRule[] = parsed.rules
    const doc = await ctx.wikiVault.saveRoutes(rules, parsed.expectedRevision)
    const value: WikiRoutesValue = { rules: doc.rules, revision: doc.revision }
    return ok(value)
  }))

  route('sources', `${BASE}/sources`, async () => {
    const list = await ctx.wikiVault.sources()
    const value: WikiSourcesValue = {
      sources: list.map(item => ({
        path: item.path.toString(),
        integrated: item.integrated,
        pages: item.pages.map(page => page.toString()),
      })),
    }
    return ok(value)
  })

  route('sourceAdd', `${BASE}/source-add`, json(async (body) => {
    const parsed = sourceAddBody.parse(body)
    const added = await ctx.wikiVault.addSource(brandSourcePath(parsed.path), parsed.text)
    const value: WikiSourceAddValue = {
      source: {
        path: added.path.toString(),
        integrated: added.integrated,
        pages: added.pages.map(page => page.toString()),
      },
    }
    return ok(value)
  }))

  route('candidates', `${BASE}/candidates`, async () => {
    const value: WikiCandidatesValue = { candidates: await ctx.wikiVault.candidates() }
    return ok(value)
  })

  route('candidateAdd', `${BASE}/candidate-add`, json(async (body) => {
    const parsed = candidateAddBody.parse(body)
    const candidate = await ctx.wikiVault.addCandidate({
      title: parsed.title,
      summary: parsed.summary,
      workspace: parsed.workspace ?? null,
    })
    const value: WikiCandidateMutationValue = { candidate }
    return ok(value)
  }))

  route('candidateDismiss', `${BASE}/candidate-dismiss`, json(async (body) => {
    const parsed = candidateDismissBody.parse(body)
    const candidate = await ctx.wikiVault.dismissCandidate(parsed.id, parsed.note ?? null)
    const value: WikiCandidateMutationValue = { candidate }
    return ok(value)
  }))

  route('reviewDispatch', `${BASE}/review-dispatch`, json(async (body) => {
    const parsed = reviewDispatchBody.parse(body)
    let request: WikiReviewDispatchRequest
    if (parsed.kind === 'candidate') {
      request = { kind: 'candidate', candidateId: parsed.candidateId }
    } else if (parsed.kind === 'source') {
      request = { kind: 'source', path: brandSourcePath(parsed.path) }
    } else if (parsed.kind === 'lint') {
      request = { kind: 'lint' }
    } else {
      request = {
        kind: 'query',
        query: parsed.query,
        ...(parsed.pages === undefined ? {} : { pages: parsed.pages.map(brandPagePath) }),
      }
    }
    const receipt = await ctx.wikiVault.dispatchReview(request)
    const value: WikiReviewDispatchApiValue = receipt
    return ok(value)
  }))

  route('delete', `${BASE}/delete`, json(async (body) => {
    const parsed = deleteBody.parse(body)
    await ctx.wikiVault.deletePage(brandPagePath(parsed.path), parsed.expectedRevision)
    const value: WikiDeleteValue = { deleted: true, path: parsed.path }
    return ok(value)
  }))

  route('rename', `${BASE}/rename`, json(async (body) => {
    const parsed = renameBody.parse(body)
    const result = await ctx.wikiVault.renamePage(
      brandPagePath(parsed.fromPath),
      brandPagePath(parsed.toPath),
      parsed.expectedRevision,
    )
    const value: WikiRenameValue = {
      page: pagePayload(result.page),
      updatedReferrers: result.updatedReferrers.map(page => page.toString()),
    }
    return ok(value)
  }))

  route('schemaGet', `${BASE}/schema-get`, async () => {
    const doc = await ctx.wikiVault.schemaDocument()
    const value: WikiSchemaValue = { text: doc.text, revision: doc.revision }
    return ok(value)
  })

  route('schemaSave', `${BASE}/schema-save`, json(async (body) => {
    const parsed = schemaSaveBody.parse(body)
    const doc = await ctx.wikiVault.saveSchema(parsed.text, parsed.expectedRevision)
    const value: WikiSchemaValue = { text: doc.text, revision: doc.revision }
    return ok(value)
  }))
}

/**
 * Wrap one JSON-body operation in this plugin's envelope.
 * @param operation - Body reader answering the operation result.
 * @returns The Fetch handler for that route.
 */
function json(
  operation: (body: unknown) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    let body: unknown
    try {
      body = await request.json()
    } catch (error) {
      return fail('prism-wiki/invalid-request', `the request body is not JSON: ${reasonOf(error)}`)
    }
    return await operation(body)
  }
}

/**
 * Wrap one route's work in this plugin's failure vocabulary.
 * @param operation - The route's work.
 * @returns The route's answer, or the mapped failure envelope.
 */
async function guard(operation: () => Promise<Response>): Promise<Response> {
  try {
    return await operation()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Project one thrown value onto a failure envelope. A write refused because the
 * stored page moved and a read of a page that is not there answer the codes the
 * page branches on; every other wiki failure carries the error's own message.
 * @param error - One thrown value.
 * @returns The failure envelope with HTTP 400.
 */
function failureOf(error: unknown): Response {
  if (error instanceof z.ZodError) return fail('prism-wiki/invalid-request', error.message)
  if (error instanceof WikiVaultError) {
    if (error.code === 'WIKI_REVISION_CONFLICT') {
      const current = error.current
      return fail(
        'prism-wiki/revision-conflict',
        error.message,
        current === undefined ? undefined : pagePayload(current),
      )
    }
    if (error.code === 'WIKI_PAGE_NOT_FOUND' || error.code === 'WIKI_SOURCE_NOT_FOUND') {
      return fail('prism-wiki/not-found', error.message)
    }
    return fail('prism-wiki/failed', error.message)
  }
  if (error instanceof WikiCandidateError) {
    if (error.code === 'WIKI_CANDIDATE_NOT_FOUND') return fail('prism-wiki/not-found', error.message)
    return fail('prism-wiki/failed', error.message)
  }
  return fail('prism-wiki/failed', reasonOf(error))
}

/**
 * Answer one successful operation.
 * @param value - The value the route's wire type declares.
 * @returns The JSON answer carrying `{ ok: true, value }`.
 */
function ok(value: unknown): Response {
  const body: WikiResponse<unknown> = { ok: true, value }
  return Response.json(body)
}

/**
 * Answer one rejected operation with the status the page reports as an error.
 * @param code - Stable discriminant the page branches on.
 * @param message - One plain-language sentence.
 * @param current - The stored page, when a revision conflict refused the write.
 * @returns The JSON answer carrying `{ ok: false, error }` and HTTP 400.
 */
function fail(code: string, message: string, current?: WikiPagePayload): Response {
  const body: WikiResponse<never> = current === undefined
    ? { ok: false, error: { code, message } }
    : { ok: false, error: { code, message, current } }
  return Response.json(body, { status: 400 })
}

/**
 * Project one stored page onto its wire payload.
 * @param page - The stored page.
 * @returns The payload the browser renders, with plain-string identity fields.
 */
function pagePayload(page: WikiPage): WikiPagePayload {
  return {
    path: page.path.toString(),
    frontmatter: page.frontmatter,
    body: page.body,
    revision: page.revision,
  }
}

/**
 * Operator-readable text for one thrown value.
 * @param error - One thrown value.
 * @returns The error's own message, or the value rendered as text.
 */
function reasonOf(error: unknown): string {
  /* v8 ignore next -- every failure a route or the vault raises is an Error instance. */
  return error instanceof Error ? error.message : String(error)
}

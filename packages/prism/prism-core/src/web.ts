/**
 * Browser-facing curator settings: two exact Fetch routes under Connection's
 * shared `/api` channel. The read answers the live volatile configuration, the
 * settings revision, and the owned rows' states; the apply route lands an
 * operator edit through the settings service — the sanctioned volatile write
 * channel, which validates the patch, edits through the loader's config
 * editor, and lets the loader commit the parsed value into the same references
 * this plugin reads. The running rows re-ensure on the next
 * `loader/volatile-update`, so an hour or switch change takes effect without a
 * restart.
 *
 * Routes rather than a channel, for the same reason `prism-wiki` gives: a
 * plugin-registered RPC channel is created through a context that does not
 * inject `webServer`, while the exact Fetch-route registry has no such
 * dependency. `webServer` is declared so the row stays pending — rather than
 * failing — in a composition that has neither web server nor browser.
 *
 * @module @prism/prism-core/web
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
// Type-only: the ctx.settings merge these routes read and write through.
import type {} from '@deepseek-ai/dsh-settings'
// Type-only: activates the `ctx.connection` Context merge these routes register on.
import type {} from '@deepseek-ai/dsh-client-connection'
// Type-only: activates the `ctx.webServer` Context merge this row declares.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { curatorRowStates } from './schedule.ts'
import type {
  CuratorResponse, CuratorSettingsApplyRequest, CuratorSettingsValue,
} from './web-contract.ts'

/** Plugin name the Cordis loader reports for this row. */
export const name = 'prism-core-web'

/** The core service, the settings writer, and the two browser registries. */
export const inject = ['prismCore', 'settings', 'connection', 'webServer'] as const

/** Path prefix every route of this plugin owns below Connection's `/api` channel. */
const BASE = '/api/prism-core'

/** The settings namespace this plugin's Config lives under: its bundle row id. */
const SETTINGS_NS = 'prism-core'

/** One JSON body turning scheduling off. */
const settingsReadBody = z.object({}).strict()

/** One JSON body applying an operator edit; every field is optional. */
const settingsApplyBody = z.object({
  enabled: z.boolean().optional(),
  hour: z.number().int().min(0).max(23).optional(),
  wikiAutoReview: z.boolean().optional(),
  wikiPromotion: z.boolean().optional(),
  expectedRevision: z.number().int().min(0),
}).strict()

/**
 * Read the live settings namespace revision.
 * @param ctx - the row's context, whose settings service describes the namespace.
 * @returns the current revision, or null when the namespace is not described.
 */
function revisionOf(ctx: Context): number | null {
  const descriptor = ctx.settings.describe().find(row => String(row.ns) === SETTINGS_NS)
  return descriptor === undefined ? null : descriptor.revision
}

/**
 * Assemble one read answer.
 * @param ctx - the row's context.
 * @returns the live configuration, revision, and row states.
 */
async function readValue(ctx: Context): Promise<CuratorSettingsValue> {
  const settings = ctx.prismCore.curatorSettings()
  const revision = revisionOf(ctx)
  const rows = await curatorRowStates(ctx)
  return {
    enabled: settings.enabled,
    hour: settings.hour,
    wikiAutoReview: settings.wikiAutoReview,
    wikiPromotion: settings.wikiPromotion,
    revision: revision ?? 0,
    rows,
  }
}

/**
 * Register every browser route on Connection's shared Fetch registry.
 * @param ctx - Registrant context carrying the core service and the settings writer.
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
      `prismCore.web.${routeName}`,
    )
  }

  route('settings', `${BASE}/settings`, async (request) => {
    const parsed = settingsReadBody.safeParse(await readBody(request))
    if (!parsed.success) return jsonAnswer({ ok: false, error: { code: 'prism-core/invalid-body', message: 'the read takes no fields' } })
    return jsonAnswer({ ok: true, value: await readValue(ctx) })
  })

  route('settings-apply', `${BASE}/settings-apply`, async (request) => {
    const parsed = settingsApplyBody.safeParse(await readBody(request))
    if (!parsed.success) {
      /* v8 ignore next -- a failed parse always carries its first issue; the fallback is defensive */
      return jsonAnswer({
        ok: false,
        error: { code: 'prism-core/invalid-body', message: `the body does not match the apply vocabulary: ${parsed.error.issues[0]?.message ?? 'unknown'}` },
      })
    }
    const body = parsed.data as CuratorSettingsApplyRequest
    // The wire names the hour `hour`; the config fields it patches are `curatorEnabled` and `curatorHour`.
    const patch: Record<string, unknown> = {}
    if (body.enabled !== undefined) patch.curatorEnabled = body.enabled
    if (body.hour !== undefined) patch.curatorHour = body.hour
    if (body.wikiAutoReview !== undefined) patch.wikiAutoReview = body.wikiAutoReview
    if (body.wikiPromotion !== undefined) patch.wikiPromotion = body.wikiPromotion
    if (Object.keys(patch).length === 0) {
      return jsonAnswer({ ok: false, error: { code: 'prism-core/invalid-body', message: 'the apply carries no field to change' } })
    }
    try {
      await ctx.settings.update(SETTINGS_NS, patch, body.expectedRevision)
    } catch (cause) {
      return jsonAnswer({ ok: false, error: failureOf(cause) })
    }
    return jsonAnswer({ ok: true, value: await readValue(ctx) })
  })
}

/**
 * Read one request's JSON body, tolerating an empty read route.
 * @param request - the incoming request.
 * @returns the decoded body, or an empty object when the body is empty.
 */
async function readBody(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/**
 * Wrap one handler so an unexpected throw still answers with the envelope.
 * @param serve - the route handler.
 * @returns the guarded handler.
 */
async function guard(serve: () => Promise<Response>): Promise<Response> {
  try {
    return await serve()
  } catch (cause) {
    return jsonAnswer({ ok: false, error: failureOf(cause) })
  }
}

/**
 * Map one thrown value onto the wire failure.
 * @param cause - the thrown value.
 * @returns the model-, here operator-facing failure.
 */
function failureOf(cause: unknown): { readonly code: string; readonly message: string } {
  /* v8 ignore next -- route failures are Errors; the string arm is a defensive fallback */
  const message = cause instanceof Error ? cause.message : String(cause)
  if (message.includes('changed since it was read')) {
    return { code: 'prism-core/conflict', message: 'the settings changed since this page read them; reload and try again' }
  }
  if (message.includes('not volatile') || message.includes('No configurable plugin entry')) {
    return { code: 'prism-core/not-configurable', message }
  }
  return { code: 'prism-core/settings-failed', message }
}

/**
 * Answer one route with the JSON envelope.
 * @param value - the envelope to serialize.
 * @returns the JSON response.
 */
function jsonAnswer(value: CuratorResponse<unknown>): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
}

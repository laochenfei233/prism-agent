/**
 * Browser half: registers the cross-agent import page inside the 数据 settings
 * section and its dictionaries. The page calls the Host import routes
 * directly; it needs no Remote namespace of its own.
 *
 * @module @prism/prism-session-import/client
 */

// Type-only: the ctx.locale Context merge and its namespace map.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the ctx.slots Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the 数据 section's `settings.data.page` SlotMap merge.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@prism/prism-data/client'
import type { Context } from '@deepseek-ai/cordis'
import { ImportSection } from './ImportSection.tsx'
import { en, zh, type ImportLocaleKey } from './locales.ts'

export type { ImportSectionProps } from './ImportSection.tsx'
export type { ImportLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Cross-agent import page copy. */
    'settings.sessionImport': ImportLocaleKey
  }
  interface SlotMap {
    /**
     * One foreign-source card shown ahead of the built-in stores on the
     * cross-agent import page. Contributions are optional feature packages;
     * the page orders them by `order` before its own list.
     */
    'settings.sessionImport.source': { kind: 'list'; scope: 'root' }
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.sessionImport'

/** Services required by the browser half. */
export const inject = ['slots', 'locale']

/**
 * Register the cross-agent import page.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'session-import: dictionaries')
  ctx.slots.inject('settings.data.page', () => ctx.slots.register({
    name: 'settings.data.page',
    id: 'cross-agent',
    locale: NS,
    children: { 'settings.sessionImport.source': { kind: 'list', scope: 'root' } },
  }, ImportSection))
}

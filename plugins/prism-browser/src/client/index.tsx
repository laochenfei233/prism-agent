/**
 * Browser half of `@prism/prism-browser`: registers bilingual Settings copy
 * and the `settings.section` occupant for pairing and status inspection.
 * @module @prism/prism-browser/client
 */

import type { Context } from '@deepseek-ai/cordis'
import { IconGlobeOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { BrowserSection } from './BrowserSection.tsx'
import { BROWSER_SETTINGS_CSS } from './css.ts'
import { en, NS, zh, type BrowserLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Browser extension settings copy. */
    'prismBrowser.settings': BrowserLocaleKey
  }
}

/** Services required by the browser half. */
export const inject = ['slots', 'locale'] as const

/** Nav glyph for the browser section; the shell keeps its gear fallback without this seat. */
function BrowserNavIcon({ size }: { size: number; active: boolean }) {
  return <IconGlobeOutlineMedium size={size} />
}

/**
 * Register the Browser extension settings section and its scoped stylesheet.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'prism-browser: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset['plugin'] = 'prism-browser'
    style.textContent = BROWSER_SETTINGS_CSS
    document.head.append(style)
    return () => { style.remove() }
  }, 'prism-browser: stylesheet')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'prism-browser',
    order: 35,
    label: () => t('nav'),
    locale: NS,
  }, BrowserSection))

  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'prism-browser',
    locale: NS,
  }, BrowserNavIcon))
}

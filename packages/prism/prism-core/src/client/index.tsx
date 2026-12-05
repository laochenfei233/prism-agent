/**
 * Browser half of Prism core: the family's About settings section — the app's
 * identity, the in-app updater, and the project links — with the official
 * brand surfaces landing alongside it.
 *
 * The About section reads the shell-injected update carrier; outside the
 * desktop shell it degrades to one static line, so the section needs no Host
 * service of its own.
 *
 * @module @prism/prism-core/client
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the ctx.slots merge and the settings.section SlotMap entry.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { IconInfoOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { AboutSection } from './about/AboutSection.tsx'
import { en, NS, zh, type AboutLocaleKey } from './about/locales.ts'

export type { AboutSectionProps } from './about/AboutSection.tsx'
export type { AboutUpdateState, ButtonState, DesktopUpdateCarrier, UpdateFailureKind, UpdatePhase } from './about/about-bridge.ts'
export { deriveButtonState, deriveSourceMode, deriveSourceView, readCarrier } from './about/about-bridge.ts'
export { NS }

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The About settings section's copy. */
    'settings.about': AboutLocaleKey
  }
}

/** Services required by the browser half. */
export const inject = ['slots', 'locale']

/** Nav glyph for the About section; the shell keeps its gear fallback without this seat. */
function AboutNavIcon({ size }: { size: number; active: boolean }) {
  return <IconInfoOutlineMedium size={size} />
}

/**
 * Register the About page once the shell's settings slot is declared.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'prism-core: About dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'about',
    order: 95,
    label: () => t('nav'),
    locale: NS,
  }, AboutSection))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'about',
    locale: NS,
  }, AboutNavIcon))
}

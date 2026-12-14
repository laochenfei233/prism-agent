/**
 * Browser half of Prism core: the family's About settings section — the app's
 * identity, the in-app updater, and the project links — plus the official
 * brand occupants: the profile-gated sidebar mark and name, and the home
 * whale frame layer.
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
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { IconClockOutlineMedium, IconInfoOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { AboutSection } from './about/AboutSection.tsx'
import { en, NS, zh, type AboutLocaleKey } from './about/locales.ts'
import { OfficialBrandMark, OfficialBrandName } from './brand/Brand.tsx'
import { PixelWhale } from './brand/home-whale/PixelWhale.tsx'
import { en as brandEn, zh as brandZh, type BrandKey } from './brand/locales.ts'
import { CuratorSection } from './curator/CuratorSection.tsx'
import { en as curatorEn, NS as CURATOR_NS, zh as curatorZh, type CuratorLocaleKey } from './curator/locales.ts'

export type { AboutSectionProps } from './about/AboutSection.tsx'
export type { AboutUpdateState, ButtonState, DesktopUpdateCarrier, UpdateFailureKind, UpdatePhase } from './about/about-bridge.ts'
export { deriveButtonState, deriveSourceMode, deriveSourceView, readCarrier } from './about/about-bridge.ts'
export { NS }
export { CURATOR_NS }
export type { CuratorSectionProps } from './curator/CuratorSection.tsx'
export { createCuratorApi, CuratorRequestError } from './curator/api.ts'
export type { CuratorApi } from './curator/api.ts'

/** Namespace owning the official wordmark's product name. */
export const BRAND_NS = 'brand'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The About settings section's copy. */
    'settings.about': AboutLocaleKey
    /** The official brand wordmark's product name. */
    brand: BrandKey
    /** The Curator settings section's copy. */
    'settings.curator': CuratorLocaleKey
  }
}

/** Services required by the browser half. */
export const inject = ['slots', 'locale']

/** Nav glyph for the About section; the shell keeps its gear fallback without this seat. */
function AboutNavIcon({ size }: { size: number; active: boolean }) {
  return <IconInfoOutlineMedium size={size} />
}

/** Nav glyph for the Curator section; the shell keeps its gear fallback without this seat. */
function CuratorNavIcon({ size }: { size: number; active: boolean }) {
  return <IconClockOutlineMedium size={size} />
}

/**
 * Register the About page, the Curator page, and the brand occupants once the
 * shell's slots are declared. An `official` client build additionally fills
 * the sidebar brand slots; every other build keeps the shell's fallback mark,
 * so the brand dictionary and sidebar seats stay gated while the whale and the
 * two settings sections register unconditionally.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'prism-core: About dictionaries')
  ctx.effect(() => ctx.locale.register(CURATOR_NS, { zh: curatorZh, en: curatorEn }), 'prism-core: curator dictionaries')
  const t = ctx.locale.bind(NS)
  const curator = ctx.locale.bind(CURATOR_NS)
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
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'curator',
    order: 96,
    label: () => curator('nav'),
    locale: CURATOR_NS,
  }, CuratorSection))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'curator',
    locale: CURATOR_NS,
  }, CuratorNavIcon))
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame',
    id: 'pixel-whale',
  }, PixelWhale))
  if (process.env.DSH_CLIENT_BUILD_PROFILE !== 'official') return
  ctx.effect(() => ctx.locale.register(BRAND_NS, { zh: brandZh, en: brandEn }), 'prism-core: brand dictionary')
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, OfficialBrandMark)
      yield ctx.slots.register({ name: 'sidebar.brand.name', locale: BRAND_NS }, OfficialBrandName)
    }))
}

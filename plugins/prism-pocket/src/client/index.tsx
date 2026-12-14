/**
 * Browser half of Prism Pocket: the mobile adaptation, page-open
 * notifications, PWA install, and the settings section.
 *
 * Every visual surface is either a slot occupant (settings section) or a
 * plugin-owned portal (notification cards); the adaptations are classes and
 * CSS anchored on the app's `[data-slot]` seams, so the desktop experience is
 * untouched when the plugin is inactive.
 *
 * @module @prism/prism-pocket/client
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: the ctx.locale Context merge and its namespace map.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the ctx.slots Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the settings.section SlotMap merge.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the session-menu SlotMap merge.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { IconPaperPlaneOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState } from 'react'
import { watchActivation } from './activate.ts'
import { installAdapter } from './adapter.ts'
import { BindWizard } from './bind-wizard.tsx'
import { POCKET_CSS } from './css.ts'
import { en, NS, zh, type PocketLocaleKey } from './locales.ts'
import { installNotify } from './notify.tsx'
import { installPwa } from './pwa.ts'
import { PocketSection } from './PocketSection.tsx'

/** Nav glyph for the Pocket section; the shell keeps its gear fallback without this seat. */
function PocketNavIcon({ size }: { size: number; active: boolean }) {
  return <IconPaperPlaneOutlineMedium size={size} />
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Pocket settings and card copy. */
    'pocket.settings': PocketLocaleKey
  }
}

/** Services required by the browser half. */
export const inject = ['slots', 'locale', 'remote', 'sessions']

/**
 * Register the pocket browser surfaces.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'pocket: dictionaries')
  const t = ctx.locale.bind(NS)

  // The page styles stay on every surface; the adaptation sheet is active-gated.
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = 'prism-pocket'
    style.textContent = POCKET_CSS
    document.head.append(style)
    return () => { style.remove() }
  }, 'pocket: page stylesheet')

  installPwa()
  ctx.effect(() => installNotify(ctx, t), 'pocket: page notifications')

  let uninstallAdapter: (() => void) | null = null
  const stopWatching = watchActivation(localStorage, (active) => {
    if (active) {
      if (uninstallAdapter === null) uninstallAdapter = installAdapter()
      return
    }
    uninstallAdapter?.()
    uninstallAdapter = null
  })
  ctx.effect(() => () => {
    stopWatching()
    uninstallAdapter?.()
    uninstallAdapter = null
  }, 'pocket: activation')

  // The client session snapshot feeds the bind wizard's session picker; a
  // host without the session layer still renders the section, just without
  // the picker step.
  const sessions = ctx.get('sessions') as { list?: { getSnapshot(): { byId?: Record<string, { title?: unknown }> } } } | undefined
  const listSessions = (): readonly { id: string; title: string }[] => {
    const byId = sessions?.list?.getSnapshot()?.byId ?? {}
    return Object.entries(byId).map(([id, record]) => ({
      id,
      title: typeof record?.title === 'string' && record.title.length > 0 ? record.title : id,
    }))
  }

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'pocket',
    order: 30,
    label: () => t('nav'),
    locale: NS,
  }, sectionProps => <PocketSection {...sectionProps} t={t} listSessions={listSessions} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'pocket',
    locale: NS,
  }, PocketNavIcon))

  // The session row's right-click entry opens the bind wizard preset to that
  // session; the settings page button covers the reverse direction.
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
    { name: 'sidebar.workspaces.session.menu.item', id: 'pocket-bind-bot', order: 620 },
    (owner: { sessionId: string; displayTitle: string; useMenuOpenState: () => readonly [boolean, (open: boolean) => void] }) => {
      const [, setMenuOpen] = owner.useMenuOpenState()
      const [open, setOpen] = useState(false)
      return (
        <>
          <button
            type='button'
            role='menuitem'
            onClick={() => { setMenuOpen(false); setOpen(true) }}
          >
            {t('wizard.menu')}
          </button>
          {open && (
            <BindWizard
              sessionId={owner.sessionId}
              displayTitle={owner.displayTitle}
              listSessions={listSessions}
              t={t}
              onClose={() => { setOpen(false) }}
            />
          )}
        </>
      )
    },
  ))
}

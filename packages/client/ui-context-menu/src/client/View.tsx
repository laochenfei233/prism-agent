/** Shared Web renderer for Client menu contributions. */
import { useCallback, useMemo } from 'react'
import { Menu, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsStore, PropsRenderSlots, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Shortcuts, ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { createMenuStore } from './store.ts'
import type { MenuActionView } from './types.ts'
import { isContextMenuTrigger } from './external-trigger.ts'

/**
 * @param actions - plain presentation.
 * @param catalog - effective user shortcuts.
 * @param renderSlot - owner-authorized keyed icon renderer.
 * @returns Existing Menu entries.
 */
export function menuEntries(
  actions: readonly MenuActionView[], catalog: readonly ShortcutCatalogEntry[],
  renderSlot: PropsRenderSlots<'contextMenu.icon'>['renderSlot'],
): MenuEntry[] {
  return actions.flatMap((action): MenuEntry[] => {
    if (action.heading === true) return [{ type: 'label', id: action.id, text: action.label, clip: true }]
    const shortcut = catalog.find(entry => entry.id === action.commandId)
    const item: MenuEntry = { id: action.id, label: action.label,
      ...(shortcut === undefined ? {} : { shortcut }),
      ...(action.disabled === undefined ? {} : { disabled: action.disabled }),
      ...(action.danger === undefined ? {} : { danger: action.danger }),
      ...(action.icon === undefined ? {} : {
        icon: renderSlot('contextMenu.icon', { icon: action.icon }, { entryKey: action.icon.key }),
      }),
      ...(action.children === undefined ? {} : { submenu: menuEntries(action.children, catalog, renderSlot) }),
    }
    return action.separatorBefore ? [{ type: 'separator', id: `${action.id}:separator` }, item] : [item]
  })
}

/** Shared overlay callbacks. */
export interface MenuOverlayInjected {
  /** `catalog` - effective user shortcuts. `anchor` - the trigger element a shared button opened with, else null. */
  hooks: { catalog: Shortcuts['catalog']; anchor: ObservableSnapshot<HTMLElement | null> }
  close: () => void
  returnFocus?: () => HTMLElement | null
  select: (id: string) => void
}
type Props = PropsStore<ReturnType<typeof createMenuStore>>
  & PropsRenderSlots<'contextMenu.content' | 'contextMenu.icon'> & InjectFace<MenuOverlayInjected> & PropsLocale<'contextMenu'>

/** @param props - registered state, target-specific legacy rows, and actions. @returns one menu and persistent feedback. */
export function MenuOverlay({ useStore, actions, renderSlot, close, select, returnFocus, useCatalog, useAnchor, t }: Props) {
  const catalog = useCatalog(value => value)
  const triggerElement = useAnchor(value => value)
  const { target, point, items, notice, occurrence, closing, replacing } = useStore(s => s)
  // A shared button anchors the card to its live control so no side covers it;
  // pointer and keyboard gestures keep the captured point.
  const anchorRef = useMemo(() => triggerElement === null ? undefined : { current: triggerElement }, [triggerElement])
  const dismissNotice = useCallback(() => { actions.notify(null) }, [actions])
  return <>
    <Menu key={occurrence} open={target !== null} anchor={null} portal autoFocus contextual returnFocus={returnFocus}
      submenuBackLabel={t('back')} isExternalTrigger={isContextMenuTrigger}
      exiting={closing ? replacing ? 'replace' : 'dismiss' : undefined}
      {...anchorRef === undefined ? { anchorPoint: point } : { anchorRef }}
      items={menuEntries(items.filter(item => !item.afterContent), catalog, renderSlot)}
      footer={menuEntries(items.filter(item => item.afterContent), catalog, renderSlot)} onClose={close} onSelect={select}>
      {target !== null && renderSlot('contextMenu.content', { target, dismiss: close }, { entryKey: target.kind })}
    </Menu>
    {notice !== null && <Toast key={notice.id} text={notice.text}
      {...notice.action === undefined ? {} : { actions: [notice.action] }}
      {...notice.success ? { tone: 'success' as const } : {}} onDone={dismissNotice} />}
  </>
}

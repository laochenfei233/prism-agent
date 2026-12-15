import { useCallback } from 'react'
import {
  IconCopyOutlineRegular, IconFolderOpenOutlineRegular, IconSettingsOutlineRegular, MenuItemButton,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  SessionMenuItemProps, SessionPathInjected, SessionSettingsInjected,
} from '../contract/slots.ts'

/**
 * Reveal the Session's working directory in the Host file manager.
 * @param props - row identity, menu dismissal, the reveal share, and locale.
 * @returns the menu row.
 */
export function RevealSessionMenuItem({ sessionId, useMenuOpenState, revealSession, t }: SessionMenuItemProps<SessionPathInjected>) {
  const [, setMenuOpen] = useMenuOpenState()
  const reveal = useCallback((): void => {
    setMenuOpen(false)
    revealSession(sessionId)
  }, [revealSession, sessionId, setMenuOpen])
  return (
    <MenuItemButton separatorBefore icon={<IconFolderOpenOutlineRegular size={14} />} onSelect={reveal}>
      {t('menu.revealSession')}
    </MenuItemButton>
  )
}

/**
 * Copy the Session's working directory path.
 * @param props - row identity, menu dismissal, the path share, and locale.
 * @returns the menu row.
 */
export function CopySessionPathMenuItem({ sessionId, useMenuOpenState, copySessionPath, t }: SessionMenuItemProps<SessionPathInjected>) {
  const [, setMenuOpen] = useMenuOpenState()
  const copyPath = useCallback((): void => {
    setMenuOpen(false)
    copySessionPath(sessionId)
  }, [copySessionPath, sessionId, setMenuOpen])
  return (
    <MenuItemButton icon={<IconCopyOutlineRegular size={14} />} onSelect={copyPath}>
      {t('menu.copySessionPath')}
    </MenuItemButton>
  )
}

/**
 * Open the product settings surface.
 * @param props - menu dismissal, the settings share, and locale.
 * @returns the menu row.
 */
export function SessionSettingsMenuItem({ useMenuOpenState, openSettings, t }: SessionMenuItemProps<SessionSettingsInjected>) {
  const [, setMenuOpen] = useMenuOpenState()
  const openSettingsMenu = useCallback((): void => {
    setMenuOpen(false)
    openSettings()
  }, [openSettings, setMenuOpen])
  return (
    <MenuItemButton separatorBefore icon={<IconSettingsOutlineRegular size={14} />} onSelect={openSettingsMenu}>
      {t('menu.settings')}
    </MenuItemButton>
  )
}

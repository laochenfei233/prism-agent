// PRISM-DIVERGENCE: replay list in docs/compose/spec/fork-upstream-divergence.md (S2), area A13.
/** Sidebar account launcher and locally authoritative sign-out action. */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Toast, Menu, IconSettingsOutlineMedium, IconSettingsOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import type {} from './account-ui.ts'
import css from './AccountMenu.module.css'

/** Account launcher composed by the settings shell. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>

/** The signed-in label stays empty while the profile loads.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account menu launcher.
 */
export function AccountMenu({
  subscribeSessionExpired, subscribeModelSignInRequired, wide, settingsShortcut, openSettings, openOnboarding, settingsOpen,
  useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount,
  showLogin, start, cancel, avatarFailed, t,
}: AccountMenuProps) {
  // The launcher outlives the panel, so a false-to-true edge is one Settings entry:
  // re-renders, section switches and tab switches inside one open must not read again.
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
  const account = useAccount(state => state)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const signedIn = account.view?.status === 'credential-stored'
  const [signInNotice, setSignInNotice] = useState(0)
  useEffect(() => subscribeModelSignInRequired?.(() => { setSignInNotice(value => value + 1) }), [subscribeModelSignInRequired])
  const [expiryNotice, setExpiryNotice] = useState(false)
  useEffect(() => subscribeSessionExpired?.(() => { setExpiryNotice(true) }), [subscribeSessionExpired])
  const profile = account.details?.profile
  const label = profile === undefined ? null : profile.status === 'ready'
    ? profile.value.name ?? profile.value.contact ?? t('signedIn') : t('signedIn')
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = useCallback(async (): Promise<void> => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()); setOpen(false) }
    catch (_error) { setSignOutImpact('unknown'); setOpen(false) }
    finally { setBusy(false) }
  }, [hasRunningAccountTasks])
  const clearSignInNotice = useCallback((): void => { setSignInNotice(0) }, [])
  const clearExpiryNotice = useCallback((): void => { setExpiryNotice(false) }, [])
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectMenuItem = useCallback((id: string): void => {
    if (id === 'settings') { setOpen(false); trigger.current?.focus(); openSettings() }
    else void requestSignOut()
  }, [openSettings, requestSignOut])
  const closeSignInDialog = useCallback((): void => { showLogin(false) }, [showLogin])
  const openApiKeyOnboarding = useCallback((): void => { showLogin(false); openOnboarding('deepseek-official') }, [showLogin, openOnboarding])
  const closeSignOutDialog = useCallback((): void => { setSignOutImpact(undefined) }, [])
  return <div className={css.root} data-inset={signedIn && wide}>
    {signInNotice > 0 && <Toast key={signInNotice} text={t('modelSignInRequired')} onDone={clearSignInNotice} />}
    {expiryNotice && <Toast text={t('sessionExpired')} onDone={clearExpiryNotice} />}
    {signedIn
      ? (
        <Menu open={open} side="top" portal autoFocus className={css.anchor}
          anchor={<button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} aria-label={t('menu')}
            aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
            <span className={css.avatar} data-avatar-status={account.avatar?.status}>
              <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} />
            </span>
            {wide && <span className={css.label}>{label}</span>}
          </button>}
          items={[
            { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />,
              ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
            { id: 'signout', label: t('signOut'), icon: <LogoutIcon />, disabled: busy },
          ]}
          onClose={closeMenu}
          onSelect={selectMenuItem} />
      )
      : (
        <button type="button" className={css.trigger} data-collapsed={!wide} aria-label={t('settings')}
          onClick={() => { openSettings() }}>
          <IconSettingsOutlineMedium size={16} />
          {wide && <span className={css.label}>{t('settings')}</span>}
        </button>
      )}
    {account.loginVisible && !account.onboarding && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} t={t}
      close={closeSignInDialog} useApiKey={openApiKeyOnboarding} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={closeSignOutDialog} t={t} />}
  </div>
}

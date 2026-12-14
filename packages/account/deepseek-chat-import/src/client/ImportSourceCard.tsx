/** Import-page source card that opens the DeepSeek export import dialog. */
// PRISM-DIVERGENCE: replay list in docs/compose/specs/deepseek-import-entry.md (S2.3).
import { useCallback, useState } from 'react'
import { IconUploadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
// Type-only: the `settings.sessionImport.source` SlotMap merge declared by the
// import page's browser half; this package only contributes an entry to it.
import type {} from '@prism/prism-session-import/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DeepseekChatImportInjected } from './ImportSessions.tsx'
import { ImportDialog } from './ImportSessions.tsx'
import css from './ImportSessions.module.css'

/**
 * Props composed by the `settings.sessionImport.source` slot. The slot runtime delivers the global standard hooks
 * (`useRemoteAccess`, `useSessions`, `useWorkspaces`) and the render factories to every component the same way it
 * delivers them to the General settings row, so the card opens the same dialog over the same seats.
 */
export type DeepseekImportSourceProps =
  PropsRuntime<'settings.sessionImport.source'>
  & PropsRenderFactories
  & InjectFace<DeepseekChatImportInjected>
  & PropsLocale<'deepseekChatImport'>

/**
 * Render the first source card of the cross-agent import page; opening it shows the same dialog the General settings
 * row uses. A Peer that may not import renders no card.
 * @param props - the shared import seats and the namespace copy.
 * @returns the source card with its dialog while open, or nothing without permission.
 */
export function DeepseekImportSource(props: DeepseekImportSourceProps) {
  const { t, useRemoteAccess, readHostLimits } = props
  const allowed = useRemoteAccess('deepseekChatImport/limits')
  /** The open dialog with the session limit the Host named for it, or null while the dialog is closed. */
  const [dialog, setDialog] = useState<{ readonly maxSessions: number | null } | null>(null)
  const closeDialog = useCallback((): void => { setDialog(null) }, [])
  if (!allowed) return null
  // The Host is asked when the user opens the import, and the dialog waits for the answer, so its sources do not
  // change under the user.
  const openDialog = (): void => { void readHostLimits().then((maxSessions) => { setDialog({ maxSessions }) }) }
  return (
    <>
      <button
        type="button"
        className={css.sourceCard}
        onClick={openDialog}
      >
        <span className={css.sourceMark} aria-hidden="true">DS</span>
        <span className={css.sourceBody}>
          <span className={css.sourceName}>{t('source.name')}</span>
          <span className={css.sourceDescription}>{t('source.description')}</span>
        </span>
        <IconUploadOutlineRegular size={18} />
      </button>
      {dialog !== null && <ImportDialog {...props} maxSessions={dialog.maxSessions} onClose={closeDialog} />}
    </>
  )
}

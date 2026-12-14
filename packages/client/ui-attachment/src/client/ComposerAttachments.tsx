import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ComposerAttachment, ComposerAttachmentsProps, ComposerImageAttachment,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  Button, IconCloseFillRegular, IconRefreshOutlineRegular, IconWarningOutlineRegular, Modal, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AttachmentRail } from '../AttachmentRail.tsx'
import type { AttachmentRailItem } from '../AttachmentRail.tsx'
import { DropOverlay } from '../DropOverlay.tsx'
import { FileCard } from '../FileCard.tsx'
import { ImageLightbox } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { attachmentRailLabels, dropOverlayLabels, fileCardLabels, lightboxLabels } from './labels.ts'
import { installDocumentDropEvents, type DirectoryDropHandler } from './drop-events.ts'
import { fileHostPath, hostPathBridge } from './host-path.ts'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './ComposerAttachments.module.css'

/** Rail item retaining its browser-owned attachment for callbacks. */
interface ComposerRailItem extends AttachmentRailItem {
  attachment: ComposerAttachment
}

/** A dropped directory awaiting the create-project decision. */
interface FolderPickup {
  /** Absolute harness-host path of the dropped directory. */
  readonly path: string
  /** Folder name shown in the dialog. */
  readonly name: string
  /** Legacy attachment intake for the whole dropped batch. */
  readonly addAsReferences: () => void
}

/** File transfer lookup and workspace adoption injected by this attachment implementation. */
export interface ComposerAttachmentsInjected {
  readonly readFileDrag: (transfer: DataTransfer) => File | undefined
  /**
   * Register one existing directory as an independent project and open it;
   * rejects with the workspace failure. Optional: without it, a dropped
   * directory keeps the legacy reference-chip intake.
   */
  readonly createProjectFromDirectory?: (path: string) => Promise<void>
}

/** The owner share and locale seat the attachment rail reads from its slot props. */
type ComposerAttachmentsInput = Pick<ComposerAttachmentsProps,
  | 'attachments' | 'canAcceptDrop' | 'onAddFiles' | 'onRemoveAttachment' | 'uploads' | 'onRetryFile'
  | 'uploadFailureText' | 'dropLimits' | 't' | 'useDocumentPortal'>

/** One rail item: the pending-file card, or the image thumbnail with its progress and removal. */
function ComposerRailCard({ attachment, uploads, t, uploadFailureText, onRemove, onRetry, onOpenPreview }: {
  readonly attachment: ComposerAttachment
  readonly uploads: ComposerAttachmentsInput['uploads']
  readonly t: ComposerAttachmentsInput['t']
  readonly uploadFailureText: ComposerAttachmentsInput['uploadFailureText']
  readonly onRemove: ComposerAttachmentsInput['onRemoveAttachment']
  readonly onRetry: ComposerAttachmentsInput['onRetryFile']
  readonly onOpenPreview: (attachment: ComposerImageAttachment) => void
}) {
  const remove = useCallback((): void => { onRemove(attachment.id) }, [attachment.id, onRemove])
  const retry = useCallback((): void => { onRetry(attachment.id) }, [attachment.id, onRetry])
  const upload = uploads[attachment.id]
  if (attachment.kind === 'file') {
    return (
      <FileCard
        name={attachment.file.name || t('file.label')}
        bytes={attachment.file.size}
        state={upload === undefined || upload.status === 'uploading'
          ? 'uploading'
          : upload.status === 'ready' ? 'ready' : 'error'}
        {...upload?.status === 'uploading' && upload.total !== undefined && upload.total > 0
          ? { progress: upload.loaded / upload.total }
          : {}}
        labels={fileCardLabels(t, attachment.file.name)}
        onRemove={remove}
        onRetry={retry}
      />
    )
  }
  // An uploading image shows its progress; a failed upload turns the thumbnail into its retry
  // control, except one the Host refused, which explains why and leaves removal as the way out.
  // The refusal is the only explanation of its warning, so a tap or click also pins it.
  const name = attachment.file.name || t('image.pending')
  const refusal = upload?.status === 'error' && upload.reason !== undefined
    ? uploadFailureText(upload.reason)
    : undefined
  return (
    <div className={css.imageItem}>
      {refusal !== undefined
        ? (
          <Tooltip label={refusal} side="top" delayMs={300} portal openOnClick>
            <button
              type="button"
              className={`${css.thumbnail} ${css.thumbnailFailed} ${css.thumbnailRefused}`}
              aria-label={refusal}
            >
              <img src={attachment.previewUrl} alt="" />
              <span className={css.failureGlyph} aria-hidden><IconWarningOutlineRegular size={16} /></span>
            </button>
          </Tooltip>
        )
        : upload?.status === 'error'
          ? (
            <Tooltip label={t('file.uploadFailed')} side="top" delayMs={300} portal>
              <button
                type="button"
                className={`${css.thumbnail} ${css.thumbnailFailed}`}
                aria-label={t('file.retry', { name })}
                onClick={() => { onRetry(attachment.id) }}
              >
                <img src={attachment.previewUrl} alt="" />
                <span className={css.failureGlyph} aria-hidden><IconRefreshOutlineRegular size={16} /></span>
              </button>
            </Tooltip>
          )
          : (
            <button
              type="button"
              className={css.thumbnail}
              title={t('image.openOriginal')}
              aria-busy={upload?.status === 'uploading'}
              onClick={() => { onOpenPreview(attachment) }}
            >
              <img src={attachment.previewUrl} alt={name} />
            </button>
          )}
      {upload?.status === 'uploading' && (
        <span className={css.progressTrack} aria-hidden>
          <span
            className={css.progressBar}
            style={upload.total === undefined || upload.total <= 0
              ? undefined
              : { width: `${String(Math.min(1, upload.loaded / upload.total) * 100)}%` }}
          />
        </span>
      )}
      <button
        type="button"
        className={css.remove}
        aria-label={t('image.remove', { name })}
        onClick={() => { onRemove(attachment.id) }}
      >
        <IconCloseFillRegular size={12} />
      </button>
    </div>
  )
}

/** Draft image previews, pending-file cards, drop target, and original-image preview. */
export function ComposerAttachments({
  attachments, canAcceptDrop, onAddFiles, onRemoveAttachment, uploads, onRetryFile, uploadFailureText, dropLimits, t, readFileDrag,
  createProjectFromDirectory,
  useDocumentPortal,
}: ComposerAttachmentsInput & InjectFace<ComposerAttachmentsInjected>) {
  const Portal = useDocumentPortal()
  const [preview, setPreview] = useState<ComposerImageAttachment | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [folderPickup, setFolderPickup] = useState<FolderPickup | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const dragDepth = useRef(0)
  const closePreview = useCallback(() => { setPreview(null) }, [])
  useEffect(() => {
    if (preview !== null && !attachments.some(attachment => attachment.id === preview.id)) setPreview(null)
  }, [attachments, preview])

  const handleDirectories = useCallback<DirectoryDropHandler>((_files, directories, addAsReferences) => {
    // A pending decision or an in-flight creation keeps its folder: further
    // drops fall back to the legacy intake instead of overwriting the pickup.
    if (folderPickup !== null || creatingProject) { addAsReferences(); return }
    const directory = directories.values().next().value
    if (directory === undefined) { addAsReferences(); return }
    const path = hostPathBridge()?.pathFor(directory) ?? fileHostPath(directory)
    // A browser drop carries no host path: keep the legacy intake and its desktop-only guidance.
    if (path === '' || createProjectFromDirectory === undefined) { addAsReferences(); return }
    setProjectError(null)
    setFolderPickup({ path, name: directory.name, addAsReferences })
  }, [folderPickup, creatingProject, createProjectFromDirectory])

  useEffect(() => {
    return installDocumentDropEvents(canAcceptDrop, onAddFiles, dragDepth, setDragActive, readFileDrag, handleDirectories)
  }, [canAcceptDrop, onAddFiles, readFileDrag, handleDirectories])

  const closeFolderPickup = useCallback((): void => {
    if (creatingProject) return
    setFolderPickup(null)
    setProjectError(null)
  }, [creatingProject])

  const createProject = useCallback((): void => {
    if (folderPickup === null || createProjectFromDirectory === undefined || creatingProject) return
    setCreatingProject(true)
    setProjectError(null)
    createProjectFromDirectory(folderPickup.path).then(() => {
      setCreatingProject(false)
      setFolderPickup(null)
    }).catch((reason: unknown) => {
      setCreatingProject(false)
      setProjectError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [folderPickup, createProjectFromDirectory, creatingProject])

  const useFolderAsReference = useCallback((): void => {
    if (creatingProject) return
    const addAsReferences = folderPickup?.addAsReferences
    setFolderPickup(null)
    setProjectError(null)
    addAsReferences?.()
  }, [folderPickup, creatingProject])

  const railItems = useMemo<ComposerRailItem[]>(() => attachments.map(attachment => ({
    id: attachment.id,
    attachment,
  })), [attachments])
  const renderRailItem = useCallback((item: ComposerRailItem) => (
    <ComposerRailCard
      attachment={item.attachment}
      uploads={uploads}
      t={t}
      uploadFailureText={uploadFailureText}
      onRemove={onRemoveAttachment}
      onRetry={onRetryFile}
      onOpenPreview={setPreview}
    />
  ), [onRemoveAttachment, onRetryFile, setPreview, t, uploadFailureText, uploads])

  return (
    <>
      {dragActive && (
        <DropOverlay
          Portal={Portal}
          disabled={!canAcceptDrop}
          labels={dropOverlayLabels(t, canAcceptDrop, dropLimits)}
        />
      )}
      {railItems.length > 0 && (
        <div className={css.rail}>
          <AttachmentRail
            items={railItems}
            labels={attachmentRailLabels(t)}
            renderItem={renderRailItem}
          />
        </div>
      )}
      {preview !== null && (
        <ImageLightbox
          src={preview.previewUrl}
          alt={preview.file.name || t('image.original')}
          labels={lightboxLabels(t)}
          onClose={closePreview}
        />
      )}
      <Modal
        open={folderPickup !== null}
        onClose={closeFolderPickup}
        closeLabel={t('attachment.folderProject.cancel')}
        title={t('attachment.folderProject.title')}
        {...folderPickup === null
          ? {}
          : { description: t('attachment.folderProject.desc', { name: folderPickup.name }) }}
        footer={(
          <>
            <Button variant="outline" disabled={creatingProject} onClick={closeFolderPickup}>
              {t('attachment.folderProject.cancel')}
            </Button>
            <Button variant="outline" disabled={creatingProject} onClick={useFolderAsReference}>
              {t('attachment.folderProject.reference')}
            </Button>
            <Button variant="primary" disabled={creatingProject} onClick={createProject}>
              {t('attachment.folderProject.create')}
            </Button>
          </>
        )}
      >
        {projectError !== null
          && <div role="alert">{t('attachment.folderProject.failed', { message: projectError })}</div>}
      </Modal>
    </>
  )
}

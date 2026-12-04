/**
 * Outbound media materialization: turn a filesystem file into a
 * {@link BotMedia} with a guessed MIME type, refusing to read oversized or
 * unreadable files so the caller degrades to a text notice.
 *
 * @module @prism/prism-pocket/bots
 */

import { readFile } from 'node:fs/promises'
import type { BotMedia } from './types.ts'

/** The largest file the outbox materializes, whatever the channels accept. */
export const MEDIA_MAX_BYTES = 48 * 1024 * 1024

/** The MIME type of every extension the channels commonly deliver. */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

/**
 * Guess the MIME type of one filename from its extension.
 * @param filename - the filename to inspect.
 * @returns the MIME type; unknown extensions read as `application/octet-stream`.
 */
export function guessMime(filename: string): string {
  const dot = filename.lastIndexOf('.')
  if (dot <= 0) return 'application/octet-stream'
  return MIME_BY_EXTENSION[filename.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Whether a MIME type renders as a picture on the channels.
 * @param mime - the MIME type to classify.
 */
export function mediaKind(mime: string): 'image' | 'file' {
  return mime.startsWith('image/') ? 'image' : 'file'
}

/**
 * The text notice that stands in for one media item on a channel without
 * media support (or past its size limit).
 * @param media - the item that could not be delivered.
 */
export function mediaFallbackText(media: BotMedia): string {
  const label = media.kind === 'image' ? '图片 · Image' : '文件 · File'
  const caption = media.caption === undefined ? '' : `\n${media.caption}`
  return `${label}: ${media.filename}${caption}`
}

/**
 * Materialize one filesystem file into a {@link BotMedia}.
 * @param path - the absolute file path to read.
 * @param filename - the filename the platform shows; defaults to the basename.
 * @param description - the caption text, when the caller supplied one.
 * @returns the media item, or undefined when the file is unreadable, empty,
 * or over the materialization cap.
 */
export async function mediaFromFile(path: string, filename?: string, description?: string): Promise<BotMedia | undefined> {
  const name = filename ?? path.split(/[\\/]/u).pop() ?? 'file'
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    return undefined
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MEDIA_MAX_BYTES) return undefined
  const mime = guessMime(name)
  return {
    kind: mediaKind(mime),
    filename: name,
    mime,
    bytes: new Uint8Array(bytes),
    ...(description !== undefined && description.length > 0 ? { caption: description } : {}),
  }
}

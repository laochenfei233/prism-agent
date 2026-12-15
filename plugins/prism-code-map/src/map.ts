/**
 * Filesystem layout, hashing, and staleness for the project code map.
 *
 * The map is project workspace data under `.dsh/context/`: a root index the
 * agent reads first and per-partition maps whose meta sidecar records the
 * sha256 of every file the partition covers. A partition whose recorded hash
 * no longer matches the file is stale; only stale files need re-surveying.
 *
 * @module prism-code-map/map
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** Deployment-owned size bounds for one deployment's map. */
export interface CodeMapBounds {
  /** Character cap on the root index. */
  readonly rootMaxChars: number
  /** Character cap on one partition's markdown. */
  readonly partitionMaxChars: number
  /** File cap on one partition's hashed file set. */
  readonly maxFilesPerPartition: number
}

/** Directory holding the partition maps, relative to the session cwd. */
const MAP_DIR = '.dsh/context/maps'

/** The root index path, relative to the session cwd. */
export const ROOT_INDEX_PATH = '.dsh/context/code-map.md'

/** A partition name: lowercase letters, digits, and hyphens, starting with a letter. */
const PARTITION_NAME = /^[a-z][a-z0-9-]{0,63}$/u

/** The per-file hashes one partition covers, as its meta sidecar stores them. */
export interface PartitionMeta {
  files: Record<string, string>
}

/**
 * Validate one partition name.
 * @param name - the model-supplied partition name.
 * @returns the trimmed name.
 * @throws when the name is outside the grammar.
 */
export function partitionName(name: string): string {
  const trimmed = name.trim()
  if (!PARTITION_NAME.test(trimmed)) {
    throw new CodeMapArgumentError(`partition name must match ${String(PARTITION_NAME)} (lowercase letters, digits, hyphens), received ${JSON.stringify(name)}`)
  }
  return trimmed
}

/**
 * One model-facing validation failure of the map layer. The tools rethrow it
 * as a `ToolArgsError`; environment failures (permissions, disk) stay
 * untouched so the tool pipeline reports them as execution failures.
 */
export class CodeMapArgumentError extends Error {}

/**
 * Reject a path that escapes the session workspace or is absolute, so a map
 * update can only ever touch files inside the project.
 * @param cwd - the session's canonical working directory.
 * @param relPath - the model-supplied workspace-relative path.
 */
export function assertInsideWorkspace(cwd: string, relPath: string): void {
  if (relPath === '' || relPath === '.') {
    throw new CodeMapArgumentError(`path must name a file, received ${JSON.stringify(relPath)}`)
  }
  if (isAbsolute(relPath)) {
    throw new CodeMapArgumentError(`path must be workspace-relative, received ${JSON.stringify(relPath)}`)
  }
  const full = resolve(cwd, relPath)
  const prefix = cwd.endsWith(sep) ? cwd : cwd + sep
  if (full !== cwd && !full.startsWith(prefix)) {
    throw new CodeMapArgumentError(`path escapes the workspace, received ${JSON.stringify(relPath)}`)
  }
}

/**
 * Hash one workspace file.
 * @param cwd - the session's canonical working directory.
 * @param relPath - the workspace-relative path.
 * @returns the sha256 hex digest, or `null` when the file does not exist or is unreadable.
 */
export async function hashFile(cwd: string, relPath: string): Promise<string | null> {
  assertInsideWorkspace(cwd, relPath)
  try {
    const bytes = await readFile(resolve(cwd, relPath))
    return createHash('sha256').update(bytes).digest('hex')
  } catch {
    // A missing or unreadable file is a staleness fact, not a tool failure.
    return null
  }
}

/**
 * Hash every file of one partition's set.
 * @param cwd - the session's canonical working directory.
 * @param relPaths - the workspace-relative paths.
 * @returns path to digest, with `null` for missing or unreadable files.
 */
export async function hashFiles(cwd: string, relPaths: readonly string[]): Promise<Record<string, string | null>> {
  const entries: Record<string, string | null> = {}
  for (const relPath of relPaths) entries[relPath] = await hashFile(cwd, relPath)
  return entries
}

/**
 * Classify one partition's recorded hashes against the current files.
 * @param cwd - the session's canonical working directory.
 * @param meta - the recorded per-file digests.
 * @returns the changed and missing paths, and the count of still-fresh ones.
 */
export async function staleness(
  cwd: string,
  meta: PartitionMeta,
): Promise<{ changed: string[]; missing: string[]; fresh: number }> {
  const changed: string[] = []
  const missing: string[] = []
  let fresh = 0
  for (const [relPath, recorded] of Object.entries(meta.files)) {
    const current = await hashFile(cwd, relPath)
    if (current === null) {
      missing.push(relPath)
      continue
    }
    if (current !== recorded) changed.push(relPath)
    else fresh++
  }
  return { changed, missing, fresh }
}

/**
 * Write one file atomically: create the parent directory, write a temp file,
 * then rename it over the target.
 * @param path - the absolute target path.
 * @param content - the full file content.
 */
async function writeAtomically(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, content)
  await rename(temp, path)
}

/**
 * Write the root index.
 * @param cwd - the session's canonical working directory.
 * @param content - the index markdown.
 * @param bounds - the deployment's size bounds.
 * @returns the absolute path written.
 * @throws when the content exceeds the root cap.
 */
export async function writeRootIndex(cwd: string, content: string, bounds: CodeMapBounds): Promise<string> {
  if (content.length > bounds.rootMaxChars) {
    throw new CodeMapArgumentError(`root index must be at most ${String(bounds.rootMaxChars)} characters (got ${String(content.length)}); keep summaries and reference partitions instead`)
  }
  const path = resolve(cwd, ROOT_INDEX_PATH)
  await writeAtomically(path, content)
  return path
}

/**
 * Write one partition map and its meta sidecar.
 * @param cwd - the session's canonical working directory.
 * @param name - the validated partition name.
 * @param content - the partition markdown.
 * @param relPaths - the workspace-relative files the partition covers.
 * @param bounds - the deployment's size bounds.
 * @returns the absolute markdown path written.
 * @throws when the content or file set exceeds the bounds, a path escapes the workspace, or a listed file is missing.
 */
export async function writePartition(
  cwd: string,
  name: string,
  content: string,
  relPaths: readonly string[],
  bounds: CodeMapBounds,
): Promise<string> {
  if (content.length > bounds.partitionMaxChars) {
    throw new CodeMapArgumentError(`partition "${name}" must be at most ${String(bounds.partitionMaxChars)} characters (got ${String(content.length)})`)
  }
  if (relPaths.length > bounds.maxFilesPerPartition) {
    throw new CodeMapArgumentError(`partition "${name}" covers more than ${String(bounds.maxFilesPerPartition)} files; split the partition`)
  }
  const files: Record<string, string | null> = await hashFiles(cwd, relPaths)
  for (const [relPath, digest] of Object.entries(files)) {
    if (digest === null) {
      // A partition covers real files; recording a hash for an absent one
      // would make the sidecar lie about what the model surveyed.
      throw new CodeMapArgumentError(`partition "${name}" lists missing file ${JSON.stringify(relPath)}`)
    }
  }
  const recorded = files as Record<string, string>
  const markdownPath = resolve(cwd, join(MAP_DIR, `${name}.md`))
  await writeAtomically(markdownPath, content)
  await writeAtomically(resolve(cwd, join(MAP_DIR, `${name}.meta.json`)), `${JSON.stringify({ files: recorded }, null, 2)}\n`)
  return markdownPath
}

/**
 * Read one partition's meta sidecar.
 * @param cwd - the session's canonical working directory.
 * @param name - the validated partition name.
 * @returns the recorded digests, or `null` when the partition has never been written.
 * @throws when the sidecar exists but is unreadable or corrupt, so a broken map fails loud instead of reading as absent.
 */
export async function readPartitionMeta(cwd: string, name: string): Promise<PartitionMeta | null> {
  let text: string
  try {
    text = await readFile(resolve(cwd, join(MAP_DIR, `${name}.meta.json`)), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || typeof (parsed as PartitionMeta).files !== 'object') {
    throw new Error(`partition "${name}" meta is not a { files } record; rewrite it with code_map_update`)
  }
  return parsed as PartitionMeta
}

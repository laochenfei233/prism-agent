/**
 * Atomic JSON store for pending knowledge-base review candidates under
 * `<vaultRoot>/.wiki/candidates.json`.
 *
 * Candidates capture substantive conversation turns or manually submitted notes
 * without modifying `wiki/` or `raw/` and without calling any model. An entry
 * moves to `dispatched` only after an operator explicitly approves it for
 * Review-Compiler Agent evaluation, or `rejected` when dismissed.
 *
 * @module @prism/prism-wiki/candidates
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { WikiCandidateSourceKind, WikiCandidateStatus, WikiReviewCandidate } from './types.ts'

/** Validated wire schema for one stored candidate record. */
const candidateSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  sourceKind: z.enum(['turn', 'raw-source', 'manual', 'flag', 'memory']),
  sourceRef: z.string().nullable(),
  workspace: z.string().nullable(),
  summary: z.string(),
  createdAt: z.string().min(1),
  status: z.enum(['pending', 'dispatched', 'rejected']),
  reviewSessionId: z.string().nullable(),
  note: z.string().nullable(),
})

/** Validated store document schema. */
const storeSchema = z.object({
  version: z.literal(1),
  candidates: z.array(candidateSchema),
})

/** Error raised when the candidate queue cannot complete a requested operation. */
export class WikiCandidateError extends Error {
  /**
   * @param message - operator-facing failure description.
   * @param code - stable machine-readable code.
   */
  constructor(message: string, readonly code: 'WIKI_CANDIDATE_NOT_FOUND' | 'WIKI_CANDIDATE_INVALID' | 'WIKI_CANDIDATE_STATE') {
    super(message)
    this.name = 'WikiCandidateError'
  }
}

/** Input to enqueue one review candidate. */
export interface AddCandidateInput {
  /** Short display title. */
  readonly title: string
  /** Origin category. */
  readonly sourceKind: WikiCandidateSourceKind
  /** Originating session id or raw path, or null. */
  readonly sourceRef: string | null
  /** Associated workspace path, or null. */
  readonly workspace: string | null
  /** Candidate content to review. */
  readonly summary: string
  /** Maximum retained `pending` candidates before evicting the oldest pending entry. */
  readonly maxPending: number
  /** Character cap enforced on `summary`. */
  readonly maxChars: number
}

/**
 * Serialized, atomic JSON persistence for pending review candidates.
 */
export class WikiCandidateStore {
  private chain: Promise<unknown> = Promise.resolve()

  /**
   * @param filePath - absolute path to `<vaultRoot>/.wiki/candidates.json`.
   */
  constructor(readonly filePath: string) {}

  /**
   * List every stored candidate, newest first.
   * @returns candidates in reverse creation order.
   */
  async list(): Promise<readonly WikiReviewCandidate[]> {
    const records = await this.readRecords()
    return [...records].reverse()
  }

  /**
   * Look up one candidate by id.
   * @param id - candidate identifier.
   * @returns the matching candidate, or null when absent.
   */
  async get(id: string): Promise<WikiReviewCandidate | null> {
    const records = await this.readRecords()
    return records.find(item => item.id === id) ?? null
  }

  /**
   * Append a new `pending` candidate, bounding its summary length and evicting
   * the oldest `pending` entry when the pending count exceeds `maxPending`.
   * @param input - candidate details and queue bounds.
   * @returns the stored candidate record.
   */
  async add(input: AddCandidateInput): Promise<WikiReviewCandidate> {
    return await this.serialize(async () => {
      const title = input.title.trim()
      if (title === '') throw new WikiCandidateError('candidate title must not be empty', 'WIKI_CANDIDATE_INVALID')
      const summaryText = input.summary.trim()
      if (summaryText === '') throw new WikiCandidateError('candidate summary must not be empty', 'WIKI_CANDIDATE_INVALID')

      const limit = Math.max(1, Math.floor(input.maxChars))
      const boundedSummary = summaryText.length <= limit
        ? summaryText
        : `${summaryText.slice(0, Math.max(0, limit - 1))}…`
      const record: WikiReviewCandidate = {
        id: `cand_${randomUUID().slice(0, 8)}`,
        title,
        sourceKind: input.sourceKind,
        sourceRef: input.sourceRef,
        workspace: input.workspace,
        summary: boundedSummary,
        createdAt: new Date().toISOString(),
        status: 'pending',
        reviewSessionId: null,
        note: null,
      }

      const existing = [...(await this.readRecords()), record]
      const trimmed = evictExcessPending(existing, Math.max(1, Math.floor(input.maxPending)))
      await this.writeRecords(trimmed)
      return record
    })
  }

  /**
   * Transition a `pending` candidate to `dispatched` with its Review-Compiler session id.
   * @param id - candidate identifier.
   * @param reviewSessionId - session id launched for this candidate.
   * @returns the updated candidate record.
   */
  async markDispatched(id: string, reviewSessionId: string): Promise<WikiReviewCandidate> {
    return await this.updateStatus(id, 'dispatched', reviewSessionId, null)
  }

  /**
   * Revert a claimed `dispatched` candidate back to `pending` when agent launch fails.
   * @param id - candidate identifier.
   * @param reviewSessionId - session id that claimed the candidate.
   * @returns nothing.
   */
  async revertDispatch(id: string, reviewSessionId: string): Promise<void> {
    await this.serialize(async () => {
      const records = [...(await this.readRecords())]
      const index = records.findIndex(item => item.id === id)
      const current = index < 0 ? undefined : records[index]
      if (current === undefined || current.status !== 'dispatched' || current.reviewSessionId !== reviewSessionId) return
      records[index] = { ...current, status: 'pending', reviewSessionId: null }
      await this.writeRecords(records)
    })
  }

  /**
   * Transition a `pending` candidate to `rejected` without launching any agent.
   * @param id - candidate identifier.
   * @param note - optional operator dismissal note.
   * @returns the updated candidate record.
   */
  async dismiss(id: string, note: string | null): Promise<WikiReviewCandidate> {
    return await this.updateStatus(id, 'rejected', null, note)
  }

  private async updateStatus(
    id: string,
    status: Exclude<WikiCandidateStatus, 'pending'>,
    reviewSessionId: string | null,
    note: string | null,
  ): Promise<WikiReviewCandidate> {
    return await this.serialize(async () => {
      const records = [...(await this.readRecords())]
      const index = records.findIndex(item => item.id === id)
      const current = index < 0 ? undefined : records[index]
      if (current === undefined) throw new WikiCandidateError(`candidate "${id}" does not exist`, 'WIKI_CANDIDATE_NOT_FOUND')
      if (current.status !== 'pending') {
        throw new WikiCandidateError(
          `candidate "${id}" is already ${current.status}`,
          'WIKI_CANDIDATE_STATE',
        )
      }
      const next: WikiReviewCandidate = {
        ...current,
        status,
        reviewSessionId: reviewSessionId ?? current.reviewSessionId,
        note: note ?? current.note,
      }
      records[index] = next
      await this.writeRecords(records)
      return next
    })
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.chain.then(operation, operation)
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  private async readRecords(): Promise<readonly WikiReviewCandidate[]> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      /* v8 ignore start -- absent store file is the normal empty case; unexpected I/O faults still rethrow. */
      if (isMissing(error)) return []
      throw error
      /* v8 ignore stop */
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      throw new WikiCandidateError(`candidates store is not valid JSON: ${String(error)}`, 'WIKI_CANDIDATE_INVALID')
    }
    const result = storeSchema.safeParse(parsedJson)
    if (!result.success) {
      throw new WikiCandidateError('candidates store does not match schema', 'WIKI_CANDIDATE_INVALID')
    }
    return result.data.candidates
  }

  private async writeRecords(candidates: readonly WikiReviewCandidate[]): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    const payload = `${JSON.stringify({ version: 1, candidates }, null, 2)}\n`
    try {
      await writeFile(temporary, payload, 'utf8')
      await rename(temporary, this.filePath)
    } catch (error) {
      /* v8 ignore start -- rename failures occur only on platform locks; temporary is always cleaned up. */
      await rm(temporary, { force: true })
      throw error
      /* v8 ignore stop */
    }
  }
}

/** Drop the oldest `pending` entries whenever pending count exceeds `maxPending`. */
function evictExcessPending(records: readonly WikiReviewCandidate[], maxPending: number): readonly WikiReviewCandidate[] {
  let pendingCount = records.filter(item => item.status === 'pending').length
  if (pendingCount <= maxPending) return records
  const kept: WikiReviewCandidate[] = []
  for (const item of records) {
    if (item.status === 'pending' && pendingCount > maxPending) {
      pendingCount -= 1
      continue
    }
    kept.push(item)
  }
  return kept
}

/** Whether a filesystem error indicates the file does not exist yet. */
/* v8 ignore start -- ENOTDIR only occurs when a parent segment is a regular file; absent files report ENOENT. */
function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
/* v8 ignore stop */

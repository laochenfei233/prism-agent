/**
 * Unit tests for the atomic review-candidate queue (`WikiCandidateStore`).
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WikiCandidateError, WikiCandidateStore } from '../src/candidates.ts'

describe('WikiCandidateStore', () => {
  let root: string
  let store: WikiCandidateStore

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'prism-wiki-candidates-'))
    store = new WikiCandidateStore(join(root, '.wiki', 'candidates.json'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('starts empty, adds bounded candidates newest-first, and looks them up by id', async () => {
    expect(await store.list()).toEqual([])
    expect(await store.get('cand_missing')).toBeNull()

    const first = await store.add({
      title: 'First finding',
      sourceKind: 'turn',
      sourceRef: 'sess-1',
      workspace: '/repo/a',
      summary: 'A'.repeat(40),
      maxPending: 5,
      maxChars: 20,
    })
    const second = await store.add({
      title: 'Second finding',
      sourceKind: 'manual',
      sourceRef: null,
      workspace: null,
      summary: 'Short note.',
      maxPending: 5,
      maxChars: 200,
    })

    expect(first.summary.length).toBe(20)
    expect(first.summary.endsWith('…')).toBe(true)
    expect(await store.get(first.id)).toEqual(first)
    expect((await store.list()).map(item => item.id)).toEqual([second.id, first.id])
  })

  it('evicts the oldest pending entry when exceeding maxPending while retaining settled entries', async () => {
    const dispatched = await store.add({
      title: 'Settled',
      sourceKind: 'manual',
      sourceRef: null,
      workspace: null,
      summary: 'Already reviewed.',
      maxPending: 2,
      maxChars: 200,
    })
    await store.markDispatched(dispatched.id, 'wiki-review-1')

    const p1 = await store.add({
      title: 'Pending 1',
      sourceKind: 'turn',
      sourceRef: 's1',
      workspace: null,
      summary: 'One',
      maxPending: 2,
      maxChars: 200,
    })
    const p2 = await store.add({
      title: 'Pending 2',
      sourceKind: 'turn',
      sourceRef: 's2',
      workspace: null,
      summary: 'Two',
      maxPending: 2,
      maxChars: 200,
    })
    const p3 = await store.add({
      title: 'Pending 3',
      sourceKind: 'turn',
      sourceRef: 's3',
      workspace: null,
      summary: 'Three',
      maxPending: 2,
      maxChars: 200,
    })

    const listed = await store.list()
    expect(listed.map(item => item.id)).toEqual([p3.id, p2.id, dispatched.id])
    expect(await store.get(p1.id)).toBeNull()
  })

  it('transitions pending candidates to dispatched or rejected and refuses invalid transitions', async () => {
    const created = await store.add({
      title: 'Review me',
      sourceKind: 'manual',
      sourceRef: null,
      workspace: null,
      summary: 'Substantive note.',
      maxPending: 5,
      maxChars: 200,
    })

    const rejected = await store.dismiss(created.id, 'Already documented')
    expect(rejected.status).toBe('rejected')
    expect(rejected.note).toBe('Already documented')

    await expect(store.markDispatched(created.id, 'sess-x')).rejects.toThrow(WikiCandidateError)
    await expect(store.dismiss('cand_missing', null)).rejects.toThrow(/does not exist/u)

    // revertDispatch rolls back a matching dispatched claim and ignores mismatches
    const claimable = await store.add({
      title: 'Claim me', sourceKind: 'manual', sourceRef: null, workspace: null,
      summary: 'Body', maxPending: 5, maxChars: 200,
    })
    await store.markDispatched(claimable.id, 'wiki-review-claim')
    await store.revertDispatch(claimable.id, 'other-session')
    expect((await store.get(claimable.id))?.status).toBe('dispatched')
    await store.revertDispatch(claimable.id, 'wiki-review-claim')
    expect((await store.get(claimable.id))?.status).toBe('pending')
    await store.revertDispatch('cand_missing', 'wiki-review-claim')
  })

  it('rejects empty title/summary and corrupt or schema-invalid JSON stores', async () => {
    await expect(store.add({
      title: '   ', sourceKind: 'manual', sourceRef: null, workspace: null,
      summary: 'x', maxPending: 5, maxChars: 200,
    })).rejects.toThrow(/title/u)
    await expect(store.add({
      title: 'ok', sourceKind: 'manual', sourceRef: null, workspace: null,
      summary: '   ', maxPending: 5, maxChars: 200,
    })).rejects.toThrow(/summary/u)

    await store.add({
      title: 'Seed', sourceKind: 'manual', sourceRef: null, workspace: null,
      summary: 'Seed text', maxPending: 5, maxChars: 200,
    })
    await writeFile(store.filePath, '{not json', 'utf8')
    await expect(store.list()).rejects.toThrow(/not valid JSON/u)

    await writeFile(store.filePath, JSON.stringify({ version: 2, candidates: [] }), 'utf8')
    await expect(store.list()).rejects.toThrow(/does not match schema/u)
  })

  it('round-trips flagged and promoted candidates and still reads a store written before the wider origins', async () => {
    const flagged = await store.add({
      title: 'Missing runbook', sourceKind: 'flag', sourceRef: null, workspace: null,
      summary: 'No runbook page exists.', maxPending: 5, maxChars: 200,
    })
    const promoted = await store.add({
      title: 'Routing rule', sourceKind: 'memory', sourceRef: 'mem_1234', workspace: '/repo/a',
      summary: 'Promoted from a memory record.', maxPending: 5, maxChars: 200,
    })

    expect((await store.list()).map(item => item.sourceKind)).toEqual(['memory', 'flag'])
    expect(await store.get(flagged.id)).toEqual(flagged)
    expect(await store.get(promoted.id)).toEqual(promoted)

    // A store written before the flag/memory origins carried only the three
    // original discriminants; the widened reader must still accept it.
    await writeFile(store.filePath, JSON.stringify({
      version: 1,
      candidates: [{
        id: 'cand_legacy', title: 'Legacy', sourceKind: 'manual', sourceRef: null,
        workspace: null, summary: 'Written by an older build.', createdAt: '2026-01-01T00:00:00.000Z',
        status: 'pending', reviewSessionId: null, note: null,
      }],
    }), 'utf8')

    const legacy = await store.list()
    expect(legacy.map(item => item.id)).toEqual(['cand_legacy'])
    expect(legacy[0]?.sourceKind).toBe('manual')
  })
})

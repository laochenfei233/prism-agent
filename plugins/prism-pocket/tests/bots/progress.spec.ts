/**
 * Long-turn progress reports: the silence threshold, the tick interval, the
 * activity description, and the unbound-session skip.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TurnProgressReporter, type ProgressConfig } from '../../src/bots/progress.ts'
import type { BotChannelId } from '../../src/bots/types.ts'

/** The tuned policy under test. */
const CONFIG: ProgressConfig = { enabled: true, startAfterMs: 90_000, intervalMs: 120_000 }

/** One reporter harness: the bound sessions, the sends, and the activity map. */
function harness(bound: ReadonlySet<string>, latest = new Map<string, string>()): {
  reporter: TurnProgressReporter
  sent: string[]
  setBound(sessionId: string, boundNow: boolean): void
} {
  const sessions = new Set(bound)
  const sent: string[] = []
  const reporter = new TurnProgressReporter({
    targetOf: sessionId => sessions.has(sessionId) ? { channel: 'telegram' as BotChannelId, chatId: 'c1' } : undefined,
    send: async (_channel, _chatId, text) => { sent.push(text) },
    latestActivityOf: sessionId => latest.get(sessionId) ?? '',
  }, CONFIG)
  return { reporter, sent, setBound: (sessionId, boundNow) => { if (boundNow) sessions.add(sessionId); else sessions.delete(sessionId) } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('TurnProgressReporter', () => {
  it('reports nothing for a turn that ends before the threshold', () => {
    const { reporter, sent } = harness(new Set(['s1']))
    reporter.turnStarted('s1')
    vi.advanceTimersByTime(89_999)
    reporter.turnEnded('s1')
    vi.advanceTimersByTime(500_000)
    expect(sent).toEqual([])
  })

  it('reports at the threshold and then every interval with the latest activity', async () => {
    const latest = new Map([['s1', 'web.fetch']])
    const { reporter, sent } = harness(new Set(['s1']), latest)
    reporter.turnStarted('s1')
    latest.set('s1', 'shell.run')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(sent).toEqual(['仍在执行 · Still running: shell.run'])
    latest.set('s1', 'fs.write')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain('fs.write')
    reporter.turnEnded('s1')
    await vi.advanceTimersByTimeAsync(1_000_000)
    expect(sent).toHaveLength(2)
  })

  it('falls back to a generic line when the session has no recorded activity', async () => {
    const { reporter, sent } = harness(new Set(['s1']))
    reporter.turnStarted('s1')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(sent[0]).toContain('执行中 · working')
  })

  it('skips unbound sessions and picks up a session bound mid-turn', async () => {
    const { reporter, sent, setBound } = harness(new Set())
    reporter.turnStarted('s1')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(sent).toEqual([])
    setBound('s1', true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sent).toHaveLength(1)
    reporter.turnEnded('s1')
  })

  it('does nothing while disabled and clears every timer on dispose', async () => {
    const sentDisabled: string[] = []
    const disabledReporter = new TurnProgressReporter(
      {
        targetOf: () => ({ channel: 'telegram' as BotChannelId, chatId: 'c1' }),
        send: async (_channel, _chatId, text) => { sentDisabled.push(text) },
        latestActivityOf: () => '',
      },
      { ...CONFIG, enabled: false },
    )
    disabledReporter.turnStarted('s1')
    await vi.advanceTimersByTimeAsync(1_000_000)
    expect(sentDisabled).toEqual([])

    const { reporter, sent } = harness(new Set(['s1']))
    reporter.turnStarted('s1')
    reporter.turnStarted('s1')
    reporter.dispose()
    await vi.advanceTimersByTimeAsync(1_000_000)
    expect(sent).toEqual([])
  })
})

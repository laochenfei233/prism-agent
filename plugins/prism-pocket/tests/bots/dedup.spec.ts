/**
 * Inbound replay dedup: the key carries the chat (Telegram message ids are
 * per-chat counters), the TTL window, and the bounded capacity.
 *
 * @module @prism/prism-pocket/tests/bots
 */

import { describe, expect, it } from 'vitest'
import { dedupKey, DEDUP_CAPACITY, DEDUP_TTL_MS, InboundDedup } from '../../src/bots/shared/dedup.ts'

describe('dedupKey', () => {
  it('separates equal message ids from different chats on one channel', () => {
    expect(dedupKey('telegram', 'chat-1', 'm-7')).not.toBe(dedupKey('telegram', 'chat-2', 'm-7'))
    expect(dedupKey('telegram', 'chat-1', 'm-7')).toBe('telegram:chat-1:m-7')
  })
})

describe('InboundDedup', () => {
  it('replays inside the TTL window and re-arms after it', () => {
    const dedup = new InboundDedup()
    expect(dedup.first('k', 1_000)).toBe(true)
    expect(dedup.first('k', 1_000 + DEDUP_TTL_MS - 1)).toBe(false)
    expect(dedup.first('k', 1_000 + DEDUP_TTL_MS)).toBe(true)
  })

  it('keeps distinct keys independent and prunes past the capacity', () => {
    const dedup = new InboundDedup()
    let now = 1_000
    let admitted = 0
    for (let index = 0; index < DEDUP_CAPACITY + 50; index += 1) {
      if (dedup.first(`k-${index}`, now)) admitted += 1
      now += 1
    }
    // Everything was new on arrival, and the oldest entries were pruned away
    // as the map stayed bounded, so a pruned key reads as new again.
    expect(admitted).toBe(DEDUP_CAPACITY + 50)
    expect(dedup.first('k-0', now)).toBe(true)
  })
})
